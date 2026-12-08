/**
 * `/external-servers/:id`: one server the customer hosts elsewhere.
 *
 * The panel for a server we do not run: its join address and the edges
 * behind it, what the backend answered the last time we asked, and the
 * connection form (address, port, edition, PROXY protocol, region). The
 * custom-domain card and the public-list editor are the same components the
 * hosted panel uses; only the API path underneath them differs.
 */
import { h, Fragment } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import { useResource } from '../lib/panel-resource.js';
import { useGlide } from '../lib/panel-glide.js';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import { isolateLtr, useT } from '../lib/i18n.js';
import { fmtAge, hostPort } from '../lib/format.js';
import { GEYSER_PORT_MAX, GEYSER_PORT_MIN, geyserPortBody, geyserPortProblem, geyserPortStart } from '../lib/geyser-port.js';
import { getQuery, navigate } from '../router.js';
import { ErrorState } from '../components/ui.js';
import { Select } from '../components/select.js';
import { showToast } from '../components/toast.js';
import { refreshServices } from '../lib/services-store.js';
import { CustomDomainCard } from './server-settings.js';
import { CommunityTab } from './server-tabs/community.js';
import { splitHostPort } from './external-server-checkout.js';

const html = htm.bind(h);

const TABS = ['overview', 'domain', 'listing'];

const STATE_CLASS = {
  online: 'is-running', offline: 'is-stopped', suspended: 'is-suspended', unknown: 'is-busy',
};

function tabOf(query) {
  const raw = String(query?.tab || '').toLowerCase();
  return TABS.includes(raw) ? raw : 'overview';
}

function StatePill({ ts, state }) {
  return html`
    <span class=${`mcsh-slist-pill mcsh-ext-pill ${STATE_CLASS[state] || 'is-busy'}`}>
      ${ts(`externalServer.state.${state || 'unknown'}`)}
    </span>
  `;
}

function CopyButton({ ts, value }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard can be denied */
    }
  }
  return html`
    <button type="button" class="mcsh-set-icon-btn" title=${ts(copied ? 'externalServer.copied' : 'externalServer.copy')} onClick=${copy}>
      <${Icon} name=${copied ? 'check' : 'copy'} size=${14} />
    </button>
  `;
}

function ProbeCard({ ts, row, geyser, onTest, testing }) {
  const probe = row?.probe || {};
  const state = row?.state || 'unknown';
  const checked = probe.checked_at ? ts('externalServer.lastChecked', { when: fmtAge(probe.checked_at) }) : ts('externalServer.neverChecked');
  return html`
    <div class="mcsh-set-card">
      <div class="mcsh-set-card-title">
        <${Icon} name="activity" size=${16} />
        <h3>${ts('externalServer.backendState')}</h3>
        <${StatePill} ts=${ts} state=${state} />
      </div>
      <p class="mcsh-set-hint">${checked}</p>
      ${probe.ok === true && html`
        <dl class="mcsh-ext-facts">
          <div><dt>${ts('externalServer.latency')}</dt><dd>${probe.latency_ms != null ? isolateLtr(`${probe.latency_ms} ms`) : '—'}</dd></div>
          <div><dt>${ts('externalServer.players')}</dt><dd>${probe.players_online ?? '—'}${probe.players_max != null ? ` / ${probe.players_max}` : ''}</dd></div>
          <div><dt>${ts('externalServer.version')}</dt><dd>${probe.version_name || '—'}</dd></div>
          <div><dt>${ts('externalServer.motd')}</dt><dd class="mcsh-ext-motd">${probe.motd || '—'}</dd></div>
        </dl>
      `}
      ${probe.ok === false && html`
        <div class="mcsh-set-banner mcsh-set-banner--err">
          <${Icon} name="alert-triangle" size=${16} />
          <p>${probe.error || ts('externalServer.testFail')}</p>
        </div>
      `}
      ${row?.bedrock_bridge && geyser && html`
        <div class=${`mcsh-set-banner ${geyser.reachable ? 'mcsh-set-banner--ok' : 'mcsh-set-banner--warn'}`} role="status">
          <${Icon} name=${geyser.reachable ? 'check-circle' : 'alert-triangle'} size=${16} />
          <p>${geyser.reachable
            ? ts('externalServer.geyserOk', { port: row.geyser_port ?? '' })
            : (geyser.message || ts('externalServer.geyserFail', { port: row.geyser_port ?? '' }))}</p>
        </div>
      `}
      <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-ext-test" disabled=${testing || state === 'suspended'} onClick=${onTest}>
        ${testing
          ? html`<${Icon} name="loader" size=${14} class="mcsh-spin-icon" /> ${ts('externalServer.testing')}`
          : html`<${Icon} name="activity" size=${14} /> ${ts('externalServer.testConnection')}`}
      </button>
    </div>
  `;
}

function ConnectionCard({ ts, row, regions, onSaved }) {
  const [form, setForm] = useState(() => formFrom(row));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    setForm(formFrom(row));
  }, [row?.updated_at, row?.upstream?.host, row?.upstream?.port, row?.geyser_port, row?.bedrock_bridge]);

  const suspended = row?.billing_status === 'suspended' || row?.state === 'suspended';
  const isBedrock = form.mode === 'minecraft_bedrock';
  const geyserOn = form.bedrock_bridge && !isBedrock;
  const geyserProblem = geyserOn ? geyserPortProblem(form.geyser_port, form.upstream_port) : '';
  const dirty = JSON.stringify(form) !== JSON.stringify(formFrom(row));

  function set(patch) {
    setForm((f) => ({ ...f, ...patch }));
    setError('');
  }

  function onHost(value) {
    const parts = splitHostPort(value);
    set({ upstream_host: parts.host, ...(parts.port ? { upstream_port: parts.port } : {}) });
  }

  async function save(e) {
    e?.preventDefault?.();
    if (!dirty || saving) return;
    const before = formFrom(row);
    const body = {};
    for (const key of Object.keys(form)) {
      if (String(form[key]) !== String(before[key])) body[key] = form[key];
    }
    if ('upstream_port' in body) body.upstream_port = Number(body.upstream_port);
    if ('location_id' in body) body.location_id = Number(body.location_id);
    if (isBedrock) {
      body.proxy_protocol = false;
      body.bedrock_bridge = false;
    }
    if (geyserProblem) {
      setError(ts(`externalServer.geyserPortProblem.${geyserProblem}`));
      return;
    }
    if (isBedrock || 'bedrock_bridge' in body || 'geyser_port' in body) {
      body.bedrock_bridge = geyserOn;
      body.geyser_port = geyserPortBody(form.bedrock_bridge, isBedrock, form.geyser_port);
    }
    setSaving(true);
    try {
      const updated = await api.patch(`portal/external-servers/${row.id}`, body);
      showToast(ts('externalServer.saved'));
      onSaved(updated);
    } catch (err) {
      setError(formatApiError(err) || ts('externalServer.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  const regionChoices = (regions || []).map((r) => ({ value: String(r.id), label: r.name }));
  // The region the route is in stays selectable even if it has no healthy
  // edge at this moment; the row should not silently move somewhere else.
  if (form.location_id !== '' && !regionChoices.some((o) => o.value === String(form.location_id))) {
    regionChoices.unshift({ value: String(form.location_id), label: row?.region?.name || `#${form.location_id}` });
  }
  return html`
    <form class="mcsh-set-card" onSubmit=${save}>
      <div class="mcsh-set-card-title">
        <${Icon} name="server" size=${16} />
        <h3>${ts('externalServer.connection')}</h3>
      </div>
      <p class="mcsh-set-hint">${ts('externalServer.connectionHint')}</p>
      ${suspended && html`
        <div class="mcsh-set-banner mcsh-set-banner--err">
          <${Icon} name="alert-triangle" size=${16} />
          <p>${ts('externalServer.suspendedNotice')}</p>
        </div>
      `}

      ${/* One group per field (the label, its control, and the option that
           belongs to it), with room between the groups. Laid flat in the
           card, "Edition" sat on the name box and "Server address" on the
           Geyser tick, and the form read as one run of text. */ ''}
      <div class="mcsh-ext-fields">
        <div class="mcsh-ext-field">
          <label class="mcsh-set-field-label" for="mcsh-ext-name">${ts('externalServer.name')}</label>
          <input id="mcsh-ext-name" class="mcsh-set-input" type="text" maxlength="100" value=${form.display_name} disabled=${suspended || saving}
            onInput=${(e) => set({ display_name: e.target.value })} />
        </div>

        <div class="mcsh-ext-field" role="group" aria-labelledby="mcsh-ext-edition">
          <span id="mcsh-ext-edition" class="mcsh-set-field-label">${ts('externalServer.edition')}</span>
          <div class="mcsh-ext-modes">
            ${[['minecraft_java', 'externalServer.java'], ['minecraft_bedrock', 'externalServer.bedrock']].map(([value, key]) => html`
              <label key=${value} class=${`mcsh-ext-mode${form.mode === value ? ' is-on' : ''}`}>
                <input type="radio" name="mcsh-ext-detail-mode" checked=${form.mode === value} disabled=${suspended || saving}
                  onChange=${() => set({ mode: value, ...(value === 'minecraft_bedrock' ? { proxy_protocol: false, bedrock_bridge: false } : {}) })} />
                <span>${ts(key)}</span>
              </label>
            `)}
          </div>
          ${!isBedrock && html`
            <label class="mcsh-set-cd-check">
              <input type="checkbox" checked=${form.bedrock_bridge} disabled=${suspended || saving}
                onChange=${(e) => set({ bedrock_bridge: e.target.checked })} />
              <span>
                <span class="mcsh-set-cd-check-title">${ts('externalServer.geyserSameAddress')}</span>
                <span class="mcsh-set-hint">${ts('externalServer.geyserSameAddressHint')}</span>
              </span>
            </label>
            ${form.bedrock_bridge && html`
              <div class="mcsh-ext-geyser">
                <label class="mcsh-set-field-label" for="mcsh-ext-geyser-port">${ts('externalServer.geyserPort')}</label>
                <input id="mcsh-ext-geyser-port" class="mcsh-set-input mcsh-set-mono mcsh-ext-geyser__port" type="number"
                  min=${GEYSER_PORT_MIN} max=${GEYSER_PORT_MAX} inputmode="numeric"
                  aria-invalid=${geyserProblem ? 'true' : 'false'} aria-describedby="mcsh-ext-geyser-port-hint"
                  value=${form.geyser_port} disabled=${suspended || saving}
                  onInput=${(e) => set({ geyser_port: e.target.value })} />
                <span id="mcsh-ext-geyser-port-hint" class="mcsh-set-hint">${ts('externalServer.geyserPortHint')}</span>
                ${geyserProblem && html`<span class="mcsh-set-hint mcsh-ext-geyser__problem" role="alert">${ts(`externalServer.geyserPortProblem.${geyserProblem}`)}</span>`}
              </div>
            `}
          `}
        </div>

        <div class="mcsh-ext-field">
          <label class="mcsh-set-field-label" for="mcsh-ext-host">${ts('externalServer.address')}</label>
          <div class="mcsh-ext-backend">
            <input id="mcsh-ext-host" class="mcsh-set-input mcsh-set-mono mcsh-ext-backend__host" type="text" maxlength="253" autocomplete="off" spellcheck="false"
              value=${form.upstream_host} disabled=${suspended || saving} onInput=${(e) => onHost(e.target.value)} />
            <input class="mcsh-set-input mcsh-set-mono mcsh-ext-backend__port" type="number" min="1" max="65535" inputmode="numeric"
              aria-label=${ts('externalServer.port')} value=${form.upstream_port} disabled=${suspended || saving}
              onInput=${(e) => set({ upstream_port: e.target.value })} />
          </div>
          <label class=${`mcsh-set-cd-check${isBedrock ? ' is-disabled' : ''}`}>
            <input type="checkbox" checked=${!isBedrock && form.proxy_protocol} disabled=${suspended || saving || isBedrock}
              onChange=${(e) => set({ proxy_protocol: e.target.checked })} />
            <span>
              <span class="mcsh-set-cd-check-title">${ts('externalServer.proxyProtocol')}</span>
              <span class="mcsh-set-hint">${isBedrock ? ts('externalServer.proxyProtocolBedrock') : ts('externalServer.proxyProtocolHint')}</span>
            </span>
          </label>
          ${!isBedrock && !form.proxy_protocol && html`
            <label class="mcsh-set-cd-check">
              <input type="checkbox" checked=${form.real_ip} disabled=${suspended || saving}
                onChange=${(e) => set({ real_ip: e.target.checked })} />
              <span>
                <span class="mcsh-set-cd-check-title">${ts('externalServer.realIp')}</span>
                <span class="mcsh-set-hint">${ts('externalServer.realIpHint')}</span>
              </span>
            </label>
          `}
        </div>

        <div class="mcsh-ext-field">
          <label class="mcsh-set-field-label" for="mcsh-ext-region">${ts('externalServer.region')}</label>
          <${Select}
            id="mcsh-ext-region"
            value=${String(form.location_id)}
            options=${regionChoices}
            disabled=${suspended || saving || !regionChoices.length}
            aria-label=${ts('externalServer.region')}
            onChange=${(value) => set({ location_id: String(value) })}
          />
        </div>
      </div>

      ${error && html`
        <div class="mcsh-set-banner mcsh-set-banner--err">
          <${Icon} name="alert-triangle" size=${16} />
          <p>${error}</p>
        </div>
      `}
      <div class="mcsh-ext-actions">
        <button type="submit" class="mcsh-btn mcsh-btn-accent" disabled=${!dirty || saving || suspended}>
          ${saving ? ts('externalServer.saving') : ts('externalServer.save')}
        </button>
      </div>
    </form>
  `;
}

function formFrom(row) {
  return {
    display_name: row?.display_name || row?.name || '',
    mode: row?.mode || 'minecraft_java',
    bedrock_bridge: Boolean(row?.bedrock_bridge),
    geyser_port: geyserPortStart(row?.geyser_port),
    upstream_host: row?.upstream?.host || '',
    upstream_port: row?.upstream?.port != null ? String(row.upstream.port) : '',
    proxy_protocol: Boolean(row?.proxy_protocol),
    real_ip: row?.real_ip !== false,
    location_id: row?.region?.id != null ? String(row.region.id) : '',
  };
}

function SetupCard({ ts, row }) {
  const proxyOn = Boolean(row?.proxy_protocol);
  return html`
    <div class="mcsh-set-card">
      <div class="mcsh-set-card-title">
        <${Icon} name="book-open" size=${16} />
        <h3>${ts('externalServer.setup.title')}</h3>
      </div>
      <ul class="mcsh-ext-setup">
        <li>${ts('externalServer.setup.noSession')}</li>
        <li>${ts('externalServer.setup.direct')}</li>
        <li>${ts('externalServer.setup.firewall')}</li>
        ${proxyOn && html`
          <li>${ts('externalServer.setup.paper')} <code>proxies.proxy-protocol: true</code></li>
          <li>${ts('externalServer.setup.velocity')} <code>haproxy-protocol = true</code></li>
          <li>${ts('externalServer.setup.waterfall')} <code>proxy_protocol: true</code></li>
        `}
      </ul>
    </div>
  `;
}

export function ExternalServerDetailPage({ id }) {
  const t = useT('account');
  const ts = useT('server');
  const tab = tabOf(getQuery());
  // The server and the regions are read under keys of their own: a server
  // opened before draws at once and asks again in the background.
  const rowRead = useResource(`external:${id}`, () => api.get(`portal/external-servers/${id}`), { words: (err) => err });
  const regionsRead = useResource('external:regions', () => api.get('portal/external-servers/regions')
    .then((data) => (Array.isArray(data?.regions) ? data.regions : [])), { words: () => 'failed' });
  const row = rowRead.data;
  const error = row ? null : (rowRead.error || null);
  const regions = regionsRead.data || [];
  const [testing, setTesting] = useState(false);
  const [geyserResult, setGeyserResult] = useState(null);
  // A tab's cards and a form's note slide into place rather than jump.
  useGlide();
  const load = () => rowRead.reload();

  function setTab(next) {
    navigate(next === 'overview' ? `/external-servers/${id}` : `/external-servers/${id}?tab=${next}`);
  }

  async function test() {
    setTesting(true);
    try {
      const res = await api.post(`portal/external-servers/${id}/test`, {});
      setGeyserResult(res?.geyser && typeof res.geyser === 'object' ? res.geyser : null);
      showToast(res?.probe?.ok ? ts('externalServer.testOk') : (res?.probe?.error || ts('externalServer.testFail')), res?.probe?.ok ? 'success' : 'error');
      await load();
    } catch (err) {
      showToast(formatApiError(err) || ts('externalServer.testFail'), 'error');
    } finally {
      setTesting(false);
    }
  }

  if (error && !row) {
    return html`
      <div class="mcsh-slist">
        <a class="mcsh-legal__back" href="/servers?tab=external" onClick=${go('/servers?tab=external')}>
          <${Icon} name="chevron-left" size=${16} />${ts('externalServer.back')}
        </a>
        <${ErrorState} message=${formatApiError(error) || ts('externalServer.notFound')} onRetry=${load} />
      </div>
    `;
  }
  if (!row) return html`<div class="mcsh-slist mcsh-ext" aria-busy="true"><div class="mcsh-skel mcsh-ext-wait"></div></div>`;

  const join = row.fqdn || row.join_address || '';
  const custom = row.custom_domain;
  const upstream = row.upstream?.host ? hostPort(row.upstream.host, row.upstream.port) : '';
  const listingService = { id: row.id, hostname: row.hostname || row.display_name, name: row.display_name };
  const domainServer = {
    join_address: join,
    subdomain: row.subdomain,
    base_domain: row.base_domain,
    is_owner: true,
  };

  return html`
    <div class="mcsh-slist mcsh-ext">
      <a class="mcsh-legal__back" href="/servers?tab=external" onClick=${go('/servers?tab=external')}>
        <${Icon} name="chevron-left" size=${16} />${ts('externalServer.back')}
      </a>

      <div class="mcsh-slist__head mcsh-ext__head">
        <div class="mcsh-set-head">
          <span class="mcsh-set-mark"><${Icon} name="globe" size=${20} /></span>
          <div>
            <h1 class="mcsh-slist__title">${row.display_name || row.name || ts('externalServer.title')}</h1>
            <p class="mcsh-slist__sub mcsh-ext__join">
              <span class="mcsh-set-mono">${join || '—'}</span>
              ${join && html`<${CopyButton} ts=${ts} value=${join} />`}
              ${upstream && html`<span class="mcsh-ext__via">→ ${upstream}</span>`}
            </p>
          </div>
        </div>
        <div class="mcsh-ext__head-actions">
          <${StatePill} ts=${ts} state=${row.state} />
          <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${`/account/subscriptions/${row.id}`} onClick=${go(`/account/subscriptions/${row.id}`)}>
            ${ts('externalServer.viewSubscription')}
          </a>
        </div>
      </div>

      <div class="mcsh-slist-switch">
        ${TABS.map((key) => html`
          <button type="button" key=${key} class=${tab === key ? 'is-active' : ''} onClick=${() => setTab(key)}>
            <${Icon} name=${{ overview: 'activity', domain: 'link', listing: 'users' }[key]} size=${16} />
            <span>${ts(`externalServer.tabs.${key}`)}</span>
          </button>
        `)}
      </div>

      ${tab === 'overview' && html`
        <div class="mcsh-set-grid">
          <div class="mcsh-set-col">
            <div class="mcsh-set-card mcsh-ext-join">
              <div class="mcsh-set-card-title">
                <${Icon} name="link" size=${16} />
                <h3>${ts('externalServer.joinAddress')}</h3>
              </div>
              <div class="mcsh-set-sub-addr">
                <span class="mcsh-set-mono">${join || '—'}</span>
                ${join && html`<${CopyButton} ts=${ts} value=${join} />`}
              </div>
              ${custom?.linked && html`
                <p class="mcsh-set-hint mcsh-ext__alias">
                  <${Icon} name="check-circle" size=${12} /> ${custom.hostname}
                </p>
              `}
              <p class="mcsh-set-hint">${ts('externalServer.joinHint')}</p>
              <dl class="mcsh-ext-facts">
                <div><dt>${ts('externalServer.region')}</dt><dd>${row.region?.name || '—'}</dd></div>
                <div><dt>${ts('externalServer.edition')}</dt><dd>${ts(row.mode === 'minecraft_bedrock' ? 'externalServer.bedrock' : 'externalServer.java')}${row.bedrock_bridge ? ` + Geyser` : ''}</dd></div>
                ${row.bedrock_bridge && row.geyser_port != null && html`<div><dt>${ts('externalServer.geyserPort')}</dt><dd class="mcsh-set-mono">${row.geyser_port}</dd></div>`}
                <div><dt>${ts('externalServer.proxyProtocolShort')}</dt><dd>${row.proxy_protocol ? ts('externalServer.on') : ts('externalServer.off')}</dd></div>
              </dl>
              ${/* The facts above describe the route; these addresses are a
                   job for the customer's firewall. A hairline keeps the two
                   from reading as one paragraph. */ ''}
              ${row.edge_addresses?.length > 0 && html`
                <div class="mcsh-ext-firewall">
                  <p class="mcsh-set-hint">${ts('externalServer.edgesHint')}</p>
                  <div class="mcsh-ext-edges">
                    ${row.edge_addresses.map((ip) => html`<span key=${ip} class="mcsh-set-mono">${ip}</span>`)}
                  </div>
                </div>
              `}
            </div>
            <${ProbeCard} ts=${ts} row=${row} geyser=${geyserResult} onTest=${test} testing=${testing} />
          </div>
          <div class="mcsh-set-col">
            <${ConnectionCard} ts=${ts} row=${row} regions=${regions} onSaved=${(updated) => { rowRead.setData(updated); setGeyserResult(null); refreshServices(); }} />
            <${SetupCard} ts=${ts} row=${row} />
          </div>
        </div>
      `}

      ${tab === 'domain' && html`
        <div class="mcsh-set-grid">
          <div class="mcsh-set-col">
            <${CustomDomainCard}
              uuid=${String(row.id)}
              server=${domainServer}
              apiBase=${`portal/external-servers/${row.id}`}
              onToast=${(msg) => { showToast(msg); load(); }}
            />
          </div>
        </div>
      `}

      ${tab === 'listing' && html`
        <${Fragment}>
          <${CommunityTab} service=${listingService} server=${{}} uuid=${null} onRefresh=${load} />
        <//>
      `}
    </div>
  `;
}
