/**
 * DDoS protection on one floating IP, at the foot of the address view: the
 * address's own protection settings, its rules, the sources blocked on it and
 * its recent attacks.
 *
 * Every address starts on the standard protection the brand's portal shares
 * with every other address. Customizing gives it a profile of its own
 * (`portal/shield/subjects/{id}/profile`), which the settings and the rules
 * then edit. Blocks and the attack list need no profile of their own. The
 * scrubbers load a change within a minute.
 */
import { h } from '../vendor/preact.mjs';
import { useMemo, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { dateTime, shortDate } from '../lib/format.js';
import { networkingApi } from '../lib/networking-api.js';
import { showToast } from '../components/toast.js';
import { Select } from '../components/select.js';
import { SkeletonRows } from '../components/skeleton.js';
import { useResource } from '../lib/panel-resource.js';
import { Alert, useConfirm } from '../components/ui.js';

const html = htm.bind(h);
const t = useT('account');

// Labels are read when drawn, so a change of language reaches them.
const MODES = {
  standard: { label: () => t('ips.shield.modes.standard'), hint: () => t('ips.shield.modeHints.standard') },
  custom: { label: () => t('ips.shield.modes.custom'), hint: () => t('ips.shield.modeHints.custom') },
  passthrough: { label: () => t('ips.shield.modes.passthrough'), hint: () => t('ips.shield.modeHints.passthrough') },
};

const ACTIONS = {
  allow: { label: () => t('ips.shield.actions.allow'), tone: 'mcsh-pill--accent' },
  deny: { label: () => t('ips.shield.actions.deny'), tone: 'mcsh-pill--danger' },
  rate_limit: { label: () => t('ips.shield.actions.rate_limit'), tone: 'mcsh-pill--warn' },
};

/** The bounds the API holds each limit to (`RateLimitsPatch`). */
const LIMITS = [
  { key: 'per_source_pps', min: 100, max: 1e7, label: () => t('ips.shield.limits.per_source_pps') },
  { key: 'aggregate_pps', min: 1e4, max: 1e8, label: () => t('ips.shield.limits.aggregate_pps') },
  { key: 'syn_pps_per_source', min: 100, max: 1e7, label: () => t('ips.shield.limits.syn_pps_per_source') },
  { key: 'icmp_pps_per_source', min: 10, max: 1e6, label: () => t('ips.shield.limits.icmp_pps_per_source') },
];

/** The API keeps a block for 30 days at most. */
const EXPIRIES = [
  { value: 'never', minutes: null, label: () => t('ips.shield.expiries.never') },
  { value: 'hour', minutes: 60, label: () => t('ips.shield.expiries.hour') },
  { value: 'day', minutes: 60 * 24, label: () => t('ips.shield.expiries.day') },
  { value: 'week', minutes: 60 * 24 * 7, label: () => t('ips.shield.expiries.week') },
  { value: 'month', minutes: 60 * 24 * 30, label: () => t('ips.shield.expiries.month') },
];

const PROTOCOLS = { 1: 'ICMP', 6: 'TCP', 17: 'UDP' };
const ACRONYM = /^(syn|udp|tcp|icmp|dns|ntp|ssdp|http|ack|rst|fin|ip|ttl)$/i;

function ipVersion(address) {
  return String(address || '').includes(':') ? 6 : 4;
}

function isIpv4(text) {
  const parts = text.split('.');
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

function isIpv6(text) {
  if (!text.includes(':') || !/^[0-9a-f:]+$/i.test(text)) return false;
  const gaps = text.split('::').length - 1;
  const groups = text.split(':');
  if (gaps > 1 || groups.some((g) => g.length > 4)) return false;
  return gaps ? groups.length <= 8 : groups.length === 8;
}

/**
 * Why `value` cannot be a source on an address of `version`, or '' when it
 * can. The API has the last word (widest range, a lone IPv6 address blocking
 * its /64); this catches what a typo gets wrong before a round trip.
 */
function sourceProblem(value, version) {
  const [addr, len, extra] = String(value || '').trim().split('/');
  const bad = version === 6 ? t('ips.shield.sourceProblem6') : t('ips.shield.sourceProblem');
  if (!addr || extra !== undefined || (len !== undefined && !/^\d{1,3}$/.test(len))) return bad;
  const family = isIpv4(addr) ? 4 : isIpv6(addr) ? 6 : 0;
  if (!family || (len !== undefined && Number(len) > (family === 4 ? 32 : 128))) return bad;
  if (family !== version) return t('ips.shield.wrongVersion', { version });
  return '';
}

function rate(value, unit) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '';
  for (const [size, prefix] of [[1e9, 'G'], [1e6, 'M'], [1e3, 'k']]) {
    if (n >= size) return `${(n / size).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${prefix}${unit}`;
  }
  return `${Math.round(n).toLocaleString()} ${unit}`;
}

function attackName(type) {
  const words = String(type || '').split(/[_\s-]+/).filter(Boolean);
  if (!words.length) return t('ips.shield.unknownAttack');
  const text = words.map((w) => (ACRONYM.test(w) ? w.toUpperCase() : w.toLowerCase())).join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function portText(min, max) {
  if (min == null && max == null) return '';
  if (max == null || min === max) return String(min ?? max);
  return `${min ?? 0}–${max}`;
}

function ruleScope(rule) {
  const port = portText(rule.dst_port_min, rule.dst_port_max);
  return [PROTOCOLS[rule.protocol] || '', port ? t('ips.shield.rulePort', { port }) : '']
    .filter(Boolean)
    .join(' ');
}

function limitText(limit) {
  return t('ips.shield.limitRange', { min: limit.min.toLocaleString(), max: limit.max.toLocaleString() });
}

function limitBad(limit, value) {
  const n = Number(value);
  return String(value).trim() === '' || !Number.isInteger(n) || n < limit.min || n > limit.max;
}

function draftOf(profile) {
  const limits = profile?.rate_limits || {};
  return {
    protection_mode: MODES[profile?.protection_mode] ? profile.protection_mode : 'custom',
    default_action: profile?.default_action === 'deny' ? 'deny' : 'allow',
    established_passthrough: profile?.established_passthrough !== false,
    limits: Object.fromEntries(LIMITS.map(({ key }) => [key, limits[key] == null ? '' : String(limits[key])])),
  };
}

/** Only what changed, so a save never rewrites a limit the customer did not touch. */
function patchOf(before, after) {
  const patch = {};
  for (const key of ['protection_mode', 'default_action', 'established_passthrough']) {
    if (after[key] !== before[key]) patch[key] = after[key];
  }
  if (after.protection_mode === 'custom') {
    const limits = {};
    for (const { key } of LIMITS) {
      if (after.limits[key] !== before.limits[key]) limits[key] = Number(after.limits[key]);
    }
    if (Object.keys(limits).length) patch.rate_limits = limits;
  }
  return patch;
}

function profileStamp(profile) {
  return JSON.stringify([
    profile?.id, profile?.protection_mode, profile?.default_action,
    profile?.established_passthrough, profile?.rate_limits,
  ]);
}

/**
 * One read of this address: `[{ data, error }, replace, reload]`. It goes
 * through the cache, so an address opened before draws what it knew and asks
 * again behind it. `name` says which read it is (`shield`, `blocks`, `events`).
 */
function useLoad(name, read, id) {
  const found = useResource(`networking:ip:${id}:${name}`, () => read(id), { words: (err) => formatApiError(err) });
  const state = { data: found.data, error: found.data ? '' : found.error };
  const replace = (data) => found.setData(data);
  async function reload() {
    try {
      replace(await read(id));
    } catch (err) {
      showToast(formatApiError(err), 'error');
    }
  }
  return [state, replace, reload];
}

function Field({ id, label, hint, error, children }) {
  return html`
    <div class="mcsh-ips-field">
      <label class="mcsh-ips-field__label" for=${id}>${label}</label>
      ${children}
      ${error
        ? html`<p class="mcsh-ips-field__hint mcsh-set-hint--bad" role="alert">${error}</p>`
        : hint && html`<p class="mcsh-ips-field__hint">${hint}</p>`}
    </div>
  `;
}

function CardHead({ icon, title }) {
  return html`
    <div class="mcsh-set-card-title">
      <${Icon} name=${icon} size=${16} />
      <h3>${title}</h3>
    </div>
  `;
}

function Loading({ error }) {
  if (error) return html`<p class="mcsh-set-hint mcsh-set-hint--bad">${error}</p>`;
  return html`<${SkeletonRows} rows=${2} height="2.75rem" panel=${false} />`;
}

function TuningForm({ id, profile, onSaved }) {
  const initial = useMemo(() => draftOf(profile), [profile]);
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const custom = draft.protection_mode === 'custom';
  const filtering = draft.protection_mode !== 'passthrough';
  const bad = Object.fromEntries(LIMITS.map((limit) => [limit.key, custom && limitBad(limit, draft.limits[limit.key])]));
  const invalid = Object.values(bad).some(Boolean);
  const patch = patchOf(initial, draft);
  const dirty = Object.keys(patch).length > 0;

  const set = (key, value) => setDraft((prev) => ({ ...prev, [key]: value }));
  const setLimit = (key, value) => setDraft((prev) => ({ ...prev, limits: { ...prev.limits, [key]: value } }));

  async function save(e) {
    e.preventDefault();
    if (!dirty || invalid) return;
    setBusy(true);
    try {
      onSaved(await networkingApi.tuneShield(id, patch));
      showToast(t('ips.shield.saved'), 'success');
    } catch (err) {
      showToast(formatApiError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  return html`
    <form class="mcsh-shield-form" onSubmit=${save}>
      <div class="mcsh-ips-fields">
        <${Field} id=${`shield-mode-${id}`} label=${t('ips.shield.mode')} hint=${MODES[draft.protection_mode].hint()}>
          <${Select}
            id=${`shield-mode-${id}`}
            class="mcsh-ips-pick"
            value=${draft.protection_mode}
            options=${Object.entries(MODES).map(([value, mode]) => ({ value, label: mode.label() }))}
            onChange=${(value) => set('protection_mode', value)}
            aria-label=${t('ips.shield.mode')}
          />
        <//>
        ${filtering && html`
          <${Field}
            id=${`shield-default-${id}`}
            label=${t('ips.shield.whenNoRule')}
            hint=${draft.default_action === 'deny' ? t('ips.shield.denyHint') : t('ips.shield.allowHint')}
          >
            <${Select}
              id=${`shield-default-${id}`}
              class="mcsh-ips-pick"
              value=${draft.default_action}
              options=${['allow', 'deny'].map((value) => ({ value, label: ACTIONS[value].label() }))}
              onChange=${(value) => set('default_action', value)}
              aria-label=${t('ips.shield.whenNoRule')}
            />
          <//>
        `}
      </div>
      ${filtering && html`
        <label class="mcsh-check mcsh-shield-check">
          <input
            type="checkbox"
            checked=${draft.established_passthrough}
            onChange=${(e) => set('established_passthrough', e.currentTarget.checked)}
          />
          <span>
            <strong>${t('ips.shield.replies')}</strong>
            <span>${t('ips.shield.repliesHint')}</span>
          </span>
        </label>
      `}
      ${custom && html`
        <fieldset class="mcsh-shield-limits">
          <legend>${t('ips.shield.limitsTitle')}</legend>
          <p class="mcsh-set-hint">${t('ips.shield.limitsHint')}</p>
          <div class="mcsh-ips-fields">
            ${LIMITS.map((limit) => html`
              <${Field}
                key=${limit.key}
                id=${`shield-${limit.key}-${id}`}
                label=${limit.label()}
                hint=${limitText(limit)}
                error=${bad[limit.key] ? limitText(limit) : ''}
              >
                <input
                  id=${`shield-${limit.key}-${id}`}
                  class="mcsh-input"
                  type="number"
                  inputmode="numeric"
                  min=${limit.min}
                  max=${limit.max}
                  step="1"
                  value=${draft.limits[limit.key]}
                  aria-invalid=${bad[limit.key] ? 'true' : undefined}
                  onInput=${(e) => setLimit(limit.key, e.currentTarget.value)}
                />
              <//>
            `)}
          </div>
        </fieldset>
      `}
      <button type="submit" class="mcsh-btn mcsh-btn-accent" disabled=${busy || !dirty || invalid}>
        ${t('ips.shield.save')}
      </button>
    </form>
  `;
}

function ProtectionCard({ id, shield, onSaved }) {
  const [busy, setBusy] = useState(false);
  const { data, error } = shield;
  const profile = data?.profile || null;
  const editable = Boolean(data?.editable);

  async function customize() {
    setBusy(true);
    try {
      onSaved(await networkingApi.tuneShield(id));
      showToast(t('ips.shield.customized'), 'success');
    } catch (err) {
      showToast(formatApiError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  return html`
    <section class="mcsh-set-card">
      <${CardHead} icon="shield" title=${t('ips.shield.title')} />
      ${!data ? html`<${Loading} error=${error} />` : html`
        <p class="mcsh-set-hint">${editable ? t('ips.shield.customHint') : t('ips.shield.defaultHint')}</p>
        ${profile?.protection_mode === 'passthrough' && html`<${Alert} tone="warn">${t('ips.shield.passthroughOn')}<//>`}
        ${editable
          ? html`<${TuningForm} key=${profileStamp(profile)} id=${id} profile=${profile} onSaved=${onSaved} />`
          : html`
            <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${customize}>
              <${Icon} name="sliders" size=${16} />
              <span>${t('ips.shield.customize')}</span>
            </button>
          `}
      `}
    </section>
  `;
}

function RuleRow({ rule, busy, onRemove }) {
  const action = ACTIONS[rule.action] || ACTIONS.deny;
  const scope = ruleScope(rule);
  return html`
    <li class=${`mcsh-shield-row${rule.enabled === false ? ' is-off' : ''}`}>
      <span class=${`mcsh-pill ${action.tone}`}>${action.label()}</span>
      <div class="mcsh-shield-row__main">
        ${rule.src_prefix ? html`<code>${rule.src_prefix}</code>` : html`<strong>${t('ips.shield.anySource')}</strong>`}
        ${scope && html`<span class="mcsh-shield-row__meta">${scope}</span>`}
      </div>
      <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy} onClick=${() => onRemove(rule)}>
        ${t('ips.shield.removeRule')}
      </button>
    </li>
  `;
}

function RulesCard({ id, version, rules, onChanged }) {
  const [action, setAction] = useState('deny');
  const [source, setSource] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const { confirm, modal } = useConfirm();
  const field = `shield-rule-${id}`;

  async function add(e) {
    e.preventDefault();
    const cidr = source.trim();
    const issue = sourceProblem(cidr, version);
    if (issue) {
      setProblem(issue);
      return;
    }
    setBusy(true);
    try {
      await networkingApi.addShieldRule(id, { name: cidr, action, src_prefix: cidr });
      setSource('');
      setProblem('');
      showToast(t('ips.shield.ruleAdded'), 'success');
      await onChanged();
    } catch (err) {
      setProblem(formatApiError(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(rule) {
    const ok = await confirm({
      title: t('ips.shield.removeRuleTitle'),
      body: t('ips.shield.removeRuleBody', { source: rule.src_prefix || t('ips.shield.anySource') }),
      confirmLabel: t('ips.shield.removeRule'),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await networkingApi.deleteShieldRule(id, rule.id);
      showToast(t('ips.shield.ruleRemoved'), 'success');
      await onChanged();
    } catch (err) {
      showToast(formatApiError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  return html`
    <section class="mcsh-set-card">
      <${CardHead} icon="filter" title=${t('ips.shield.rulesTitle')} />
      <p class="mcsh-set-hint">${t('ips.shield.rulesHint')}</p>
      ${rules.length
        ? html`<ul class="mcsh-shield-list">${rules.map((rule) => html`<${RuleRow} key=${rule.id} rule=${rule} busy=${busy} onRemove=${remove} />`)}</ul>`
        : html`<p class="mcsh-shield-empty">${t('ips.shield.noRules')}</p>`}
      <form class="mcsh-shield-add" onSubmit=${add}>
        <div class="mcsh-ips-fields">
          <${Field} id=${`${field}-action`} label=${t('ips.shield.ruleAction')}>
            <${Select}
              id=${`${field}-action`}
              class="mcsh-ips-pick"
              value=${action}
              options=${['deny', 'allow'].map((value) => ({ value, label: ACTIONS[value].label() }))}
              onChange=${setAction}
              aria-label=${t('ips.shield.ruleAction')}
            />
          <//>
          <${Field}
            id=${`${field}-source`}
            label=${t('ips.shield.source')}
            hint=${version === 6 ? t('ips.shield.sourceHint6') : t('ips.shield.sourceHint')}
            error=${problem}
          >
            <input
              id=${`${field}-source`}
              class="mcsh-input mcsh-mono"
              maxlength="49"
              autocomplete="off"
              spellcheck=${false}
              placeholder=${version === 6 ? '2001:db8::1' : '203.0.113.7'}
              value=${source}
              aria-invalid=${problem ? 'true' : undefined}
              onInput=${(e) => { setSource(e.currentTarget.value); setProblem(''); }}
            />
          <//>
        </div>
        <button type="submit" class="mcsh-btn mcsh-btn-ghost" disabled=${busy || !source.trim()}>
          <${Icon} name="plus" size=${16} />
          <span>${t('ips.shield.addRule')}</span>
        </button>
      </form>
      ${modal}
    </section>
  `;
}

function BlockRow({ row, busy, supportHref, onUnblock }) {
  const staff = row.removable === false;
  const meta = [
    row.reason || '',
    row.created_at ? t('ips.shield.added', { date: shortDate(row.created_at) }) : '',
    row.expires_at ? t('ips.shield.expires', { date: dateTime(row.expires_at) }) : '',
  ].filter(Boolean);
  return html`
    <li class="mcsh-shield-row">
      <div class="mcsh-shield-row__main">
        <span class="mcsh-shield-row__line">
          <code>${row.cidr || row.address}</code>
          ${staff && html`<span class="mcsh-pill mcsh-pill--info">${t('ips.shield.staffBlock')}</span>`}
        </span>
        ${meta.length > 0 && html`<span class="mcsh-shield-row__meta">${meta.join(' · ')}</span>`}
      </div>
      ${staff
        ? html`<a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${supportHref} onClick=${go(supportHref)}>${t('ips.shield.askSupport')}</a>`
        : html`
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy} onClick=${() => onUnblock(row)}>
            ${t('ips.shield.unblock')}
          </button>
        `}
    </li>
  `;
}

function BlocksCard({ id, version, blocks, passthrough, supportHref, onChange }) {
  const [address, setAddress] = useState('');
  const [reason, setReason] = useState('');
  const [expiry, setExpiry] = useState('never');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const { confirm, modal } = useConfirm();
  const { data, error } = blocks;
  const list = data?.blocked_sources || [];
  const max = Number(data?.max_blocks) || 0;
  const full = max > 0 && list.length >= max;
  const choice = EXPIRIES.find((x) => x.value === expiry) || EXPIRIES[0];
  const field = `shield-block-${id}`;

  async function block(e) {
    e.preventDefault();
    const source = address.trim();
    const issue = sourceProblem(source, version);
    if (issue) {
      setProblem(issue);
      return;
    }
    setBusy(true);
    try {
      const row = await networkingApi.blockSource(id, {
        address: source,
        reason: reason.trim() || null,
        expires_minutes: choice.minutes,
      });
      onChange({ ...data, blocked_sources: [row, ...list.filter((b) => b.id !== row.id)] });
      setAddress('');
      setReason('');
      setProblem('');
      showToast(t('ips.shield.blocked', { source: row?.cidr || source }), 'success');
    } catch (err) {
      setProblem(formatApiError(err));
    } finally {
      setBusy(false);
    }
  }

  async function unblock(row) {
    const ok = await confirm({
      title: t('ips.shield.unblockTitle', { source: row.cidr }),
      body: t('ips.shield.unblockBody', { source: row.cidr }),
      confirmLabel: t('ips.shield.unblock'),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await networkingApi.unblockSource(id, row.id);
      onChange({ ...data, blocked_sources: list.filter((b) => b.id !== row.id) });
      showToast(t('ips.shield.unblocked', { source: row.cidr }), 'success');
    } catch (err) {
      showToast(formatApiError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  return html`
    <section class="mcsh-set-card">
      <${CardHead} icon="ban" title=${t('ips.shield.blocksTitle')} />
      <p class="mcsh-set-hint">${t('ips.shield.blocksHint')}</p>
      ${passthrough && html`<${Alert} tone="warn">${t('ips.shield.passthroughNote')}<//>`}
      ${!data ? html`<${Loading} error=${error} />` : html`
        ${list.length
          ? html`
            <ul class="mcsh-shield-list">
              ${list.map((row) => html`
                <${BlockRow} key=${row.id} row=${row} busy=${busy} supportHref=${supportHref} onUnblock=${unblock} />
              `)}
            </ul>
          `
          : html`<p class="mcsh-shield-empty">${t('ips.shield.noBlocks')}</p>`}
        ${full
          ? html`<div class="mcsh-shield-add"><${Alert} tone="info">${t('ips.shield.blocksFull', { max })}<//></div>`
          : html`
            <form class="mcsh-shield-add" onSubmit=${block}>
              <div class="mcsh-ips-fields">
                <${Field}
                  id=${`${field}-source`}
                  label=${t('ips.shield.source')}
                  hint=${version === 6 ? t('ips.shield.blockHint6') : t('ips.shield.sourceHint')}
                  error=${problem}
                >
                  <input
                    id=${`${field}-source`}
                    class="mcsh-input mcsh-mono"
                    maxlength="49"
                    autocomplete="off"
                    spellcheck=${false}
                    placeholder=${version === 6 ? '2001:db8::1' : '203.0.113.7'}
                    value=${address}
                    aria-invalid=${problem ? 'true' : undefined}
                    onInput=${(e) => { setAddress(e.currentTarget.value); setProblem(''); }}
                  />
                <//>
                <${Field} id=${`${field}-reason`} label=${t('ips.shield.reason')}>
                  <input
                    id=${`${field}-reason`}
                    class="mcsh-input"
                    maxlength="255"
                    value=${reason}
                    onInput=${(e) => setReason(e.currentTarget.value)}
                  />
                <//>
                <${Field}
                  id=${`${field}-expiry`}
                  label=${t('ips.shield.expiry')}
                  hint=${choice.minutes ? t('ips.shield.expiresHint') : t('ips.shield.staysHint')}
                >
                  <${Select}
                    id=${`${field}-expiry`}
                    class="mcsh-ips-pick"
                    value=${expiry}
                    options=${EXPIRIES.map((x) => ({ value: x.value, label: x.label() }))}
                    onChange=${setExpiry}
                    aria-label=${t('ips.shield.expiry')}
                  />
                <//>
              </div>
              <button type="submit" class="mcsh-btn mcsh-btn-ghost" disabled=${busy || !address.trim()}>
                <${Icon} name="ban" size=${16} />
                <span>${t('ips.shield.block')}</span>
              </button>
            </form>
          `}
      `}
      ${modal}
    </section>
  `;
}

function AttackRow({ event, address }) {
  const peak = [rate(event.pps, 'pps'), rate(event.bps, 'bps')].filter(Boolean).join(' · ');
  const meta = [
    event.address && event.address !== address ? event.address : '',
    event.started_at ? t('ips.shield.started', { date: dateTime(event.started_at) }) : '',
    peak ? t('ips.shield.peak', { rate: peak }) : '',
  ].filter(Boolean);
  return html`
    <li class="mcsh-shield-row">
      <div class="mcsh-shield-row__main">
        <strong>${attackName(event.attack_type)}</strong>
        ${meta.length > 0 && html`<span class="mcsh-shield-row__meta">${meta.join(' · ')}</span>`}
      </div>
      <span class=${`mcsh-pill ${event.active ? 'mcsh-pill--danger' : 'mcsh-pill--muted'}`}>
        ${event.active ? t('ips.shield.ongoing') : t('ips.shield.ended')}
      </span>
    </li>
  `;
}

function AttacksCard({ events, address }) {
  const { data, error } = events;
  const list = data?.events || [];
  return html`
    <section class="mcsh-set-card">
      <${CardHead} icon="activity" title=${t('ips.shield.attacksTitle')} />
      <p class="mcsh-set-hint">${t('ips.shield.attacksHint')}</p>
      ${!data
        ? html`<${Loading} error=${error} />`
        : list.length
          ? html`<ul class="mcsh-shield-list">${list.map((event) => html`<${AttackRow} key=${event.id} event=${event} address=${address} />`)}</ul>`
          : html`<p class="mcsh-shield-empty">${t('ips.shield.noAttacks')}</p>`}
    </section>
  `;
}

/**
 * `serviceId` is the address's platform service id, the one `portal/ips/{id}`
 * takes. `supportService` is its row in the services list, which a support
 * ticket links to.
 */
export function IpShield({ serviceId, address, supportService }) {
  const id = Number(serviceId);
  const version = ipVersion(address);
  const [shield, setShield, reloadShield] = useLoad('shield', networkingApi.shieldProfile, id);
  const [blocks, setBlocks] = useLoad('blocks', networkingApi.blockedSources, id);
  const [events] = useLoad('events', networkingApi.shieldEvents, id);
  const passthrough = shield.data?.profile?.protection_mode === 'passthrough';
  const query = new URLSearchParams({ from: `${location.pathname}${location.search}` });
  if (supportService) query.set('service', String(supportService));
  const supportHref = `/support/new?${query}`;

  return html`
    <div class="mcsh-shield" id="ddos-protection">
      <${ProtectionCard} id=${id} shield=${shield} onSaved=${setShield} />
      ${shield.data?.editable && html`
        <${RulesCard} id=${id} version=${version} rules=${shield.data.rules || []} onChanged=${reloadShield} />
      `}
      <${BlocksCard}
        id=${id}
        version=${version}
        blocks=${blocks}
        passthrough=${passthrough}
        supportHref=${supportHref}
        onChange=${setBlocks}
      />
      <${AttacksCard} events=${events} address=${address} />
    </div>
  `;
}
