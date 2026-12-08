/**
 * Email services: every Mail Hosting and SMTP Relay service the brand's
 * customers hold, and one service's domains, mailboxes or credentials,
 * delivery log and usage. Staff see what the customer has under Account →
 * Email.
 *
 * Talks to /api/v1/orgs/{slug}/mail/tenants/... (app/domains/mail/org), the
 * customer route table installed for staff, so nothing here can do what a
 * customer could not do to their own service. That is also why there is no
 * freeze or restore here: the platform freezes sending on its own when the
 * bounce or complaint rate crosses its threshold (app/modules/mail/
 * reputation.py) and only platform operations lift it (the admin console's
 * unfreeze, `mail.manage`). The record explains a freeze; it cannot end one.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from '../components/toast.js';
import { Select } from '../components/select.js';
import { SkeletonRows } from '../components/skeleton.js';
import { rememberRecord } from '../components/staff-palette.js';
import { roleLabel, useMe } from '../lib/staff-view.js';
import { describeDevice } from '../lib/device.js';
import {
  Bars,
  Button,
  Callout,
  CopyButton,
  CopyText,
  CustomerLink,
  DataTable,
  EMPTY,
  Facts,
  Field,
  HelpTip,
  IdChip,
  Inline,
  Link,
  LoadError,
  Menu,
  Meter,
  Panel,
  RowSub,
  RowTitle,
  SearchField,
  StaffModal,
  StaffPage,
  Stat,
  StatStrip,
  StatusPill,
  Tabs,
  TextInput,
  Toolbar,
  ago,
  bytes,
  customerHref,
  dateOnly,
  describe,
  humanize,
  iconNode,
  num,
  useLoad,
  useStaffConfirm,
  useTab,
  useUrlFilters,
  when,
} from '../components/staff-ui.js';

const html = htm.bind(h);

export function kindLabel(kind) {
  return kind === 'relay' ? 'SMTP Relay' : 'Mail Hosting';
}

/**
 * The list and its counts are open to every staff role; one service's record
 * (domains, mailboxes, credentials, log, usage) answers 403 to billing and
 * read-only (`_WRITE_ROLES` in app/domains/mail/org/router.py), which is not
 * the order `can()` mirrors: billing sits above support there. So the roles
 * are named here, and a row only links where the record would open.
 */
const RECORD_ROLES = ['owner', 'admin', 'support_tier3', 'support'];

function opensRecords(me) {
  return Boolean(me) && RECORD_ROLES.includes(String(me.role || '').toLowerCase());
}

function RecordRolesNote({ me }) {
  return html`
    <${Callout} tone="info" icon="lock" compact>
      Service records (domains, mailboxes, delivery log) open for the owner, admin and Tier 3 support roles.
      The ${me.role ? roleLabel(me.role).replace(/^(?!Tier )(\w)/, (c) => c.toLowerCase()) : 'read-only'} role sees this list and the customer each service links to.
    <//>
  `;
}

/** The list carries domain names; the summary carries domain rows. */
function firstDomain(t) {
  const d = (t.domains || [])[0];
  return typeof d === 'string' ? d : d?.domain || '';
}

function tenantTitle(t) {
  return t.label || firstDomain(t) || `${kindLabel(t.kind)} #${t.id}`;
}

/** How many mailboxes (or, on a relay, credentials) the service holds. */
function seats(t) {
  const c = t.counts || {};
  return Number((t.kind === 'relay' ? c.relay_credential : c.mailbox) || 0);
}

/** "6 / 10" against a plan limit; just "6" when the plan sets none or the API did not say. */
function ofQuota(n, quota) {
  const q = Number(quota);
  return q > 0 ? `${num(n || 0)} / ${num(q)}` : num(n || 0);
}

/** A panel's count against the plan: "2 of 3 the plan allows", or the count alone without a limit. */
function allowed(n, quota) {
  const q = Number(quota);
  return q > 0 ? `${num(n || 0)} of ${num(q)} the plan allows` : `${num(n || 0)} on this service`;
}

/** A plan figure with its noun, or the dash when the plan does not say. */
function planCount(n, noun, plural = `${noun}s`) {
  const v = Number(n);
  return v > 0 ? `${num(v)} ${v === 1 ? noun : plural}` : `${EMPTY} ${plural}`;
}

/**
 * The plan in words, the same in the list's Plan column and the record's Plan
 * fact: what a relay may send a month, what a hosting plan holds.
 */
function planWords(t) {
  return t.kind === 'relay'
    ? `${planCount(t.quota_messages_month, 'message')} a month`
    : `${planCount(t.quota_mailboxes, 'mailbox', 'mailboxes')} \u00b7 ${Number(t.quota_storage_bytes) > 0 ? bytes(t.quota_storage_bytes) : `${EMPTY} storage`}`;
}

/** What the plan adds beyond `planWords`: the relay's hourly ceiling and seats, the hosting plan's domains. */
function planExtras(t) {
  return t.kind === 'relay'
    ? `${planCount(t.rate_per_hour, 'message')} an hour \u00b7 ${planCount(t.quota_mailboxes, 'credential')}`
    : planCount(t.quota_domains, 'domain');
}

/** Nothing more fits the plan: the seats or the domains are at quota. */
function atLimit(t) {
  const c = t.counts || {};
  return (Number(t.quota_mailboxes) > 0 && seats(t) >= Number(t.quota_mailboxes))
    || (Number(t.quota_domains) > 0 && Number(c.domains || 0) >= Number(t.quota_domains));
}

/** One line for the things that go wrong, shared by the list's pills and the record's callout. */
function frozenPill(size) {
  return html`<${StatusPill} status="suspended" label="Sending frozen" size=${size} title="Outbound mail paused by the platform for bounces or complaints" />`;
}

/** The `useRun` of every tab: one busy key at a time; `failed` opens the error toast ("Could not remove example.com"). */
function useAct() {
  const [busy, setBusy] = useState('');
  const act = async (key, fn, failed = 'Could not do that') => {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      showToast(`${failed} \u00b7 ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };
  return { busy, act };
}

// ------------------------------------------------------------------ list page

/** The filters the address carries. `kind` and `state` are the two tiles rows; the search is free text. */
const FILTERS = { q: '', kind: 'all', state: 'all' };

const KINDS = [
  { value: 'all', label: 'Any kind' },
  { value: 'hosting', label: 'Mail Hosting' },
  { value: 'relay', label: 'SMTP Relay' },
];

const STATES = [
  { value: 'all', label: 'Any state' },
  { value: 'active', label: 'Active' },
  { value: 'suspended', label: 'Suspended' },
  { value: 'frozen', label: 'Sending frozen' },
  { value: 'limit', label: 'At plan limit' },
];

/** The tiles: each one a filter, each with the count it would show. */
const TILES = [
  { key: 'all', label: 'All services', icon: 'mail', tone: 'muted', sub: 'Every service on the brand', href: '/staff/mail', on: (f) => f.kind === 'all' && f.state === 'all' },
  { key: 'hosting', label: 'Mail Hosting', icon: 'inbox', tone: 'mem', sub: 'Mailboxes on the cluster', href: '/staff/mail?kind=hosting', on: (f) => f.kind === 'hosting' && f.state === 'all' },
  { key: 'relay', label: 'SMTP Relay', icon: 'send', tone: 'cpu', sub: 'Sending only, by credential', href: '/staff/mail?kind=relay', on: (f) => f.kind === 'relay' && f.state === 'all' },
  { key: 'frozen', label: 'Sending frozen', icon: 'pause', tone: 'danger', sub: 'Paused by the platform', href: '/staff/mail?state=frozen', on: (f) => f.state === 'frozen' },
  { key: 'limit', label: 'At plan limit', icon: 'gauge', tone: 'warn', sub: 'Nothing more fits the plan', href: '/staff/mail?state=limit', on: (f) => f.state === 'limit' },
];

function inState(t, state) {
  if (state === 'frozen') return Boolean(t.sending_frozen);
  if (state === 'limit') return atLimit(t);
  if (state === 'active' || state === 'suspended') return t.status === state;
  return true;
}

function matches(t, needle) {
  const hay = [
    ...(t.domains || []).map((d) => (typeof d === 'string' ? d : d?.domain)),
    t.label, t.customer?.email, t.customer?.name, t.org_service?.hostname, `#${t.id}`, String(t.id),
  ].filter(Boolean).join(' ').toLowerCase();
  return hay.includes(needle);
}

export function StaffMailPage() {
  const { filters, update, reset, isFiltered } = useUrlFilters(FILTERS);
  const { q, kind, state } = filters;
  const me = useMe();
  const opens = opensRecords(me);
  // The whole directory in one call (the API caps at 500): the tiles count
  // it, and every filter here is a filter on what is already loaded.
  const list = useLoad(() => staffApi.get('mail/tenants?limit=500'), []);
  const overview = useLoad(() => staffApi.get('mail/overview').catch(() => null), []);
  const all = list.data?.items || [];
  const needle = q.trim().toLowerCase();
  const rows = all.filter((t) => (kind === 'all' || t.kind === kind) && inState(t, state) && (!needle || matches(t, needle)));
  const counts = {
    all: overview.data?.tenants ?? all.length,
    hosting: all.filter((t) => t.kind === 'hosting').length,
    relay: all.filter((t) => t.kind === 'relay').length,
    frozen: overview.data?.sending_frozen ?? all.filter((t) => t.sending_frozen).length,
    limit: all.filter(atLimit).length,
  };
  const chips = [
    kind !== 'all' && { key: 'kind', label: `Kind: ${kindLabel(kind)}`, onRemove: () => update({ kind: 'all' }) },
    state !== 'all' && { key: 'state', label: `State: ${STATES.find((s) => s.value === state)?.label || humanize(state)}`, onRemove: () => update({ state: 'all' }) },
    q && { key: 'q', label: `\u201c${q}\u201d`, onRemove: () => update({ q: '' }) },
  ];
  const loadingFirst = list.loading && !list.data;
  const [updatedAt, setUpdatedAt] = useState(null);
  useEffect(() => { if (list.data) setUpdatedAt(new Date()); }, [list.data]);

  return html`
    <${StaffPage} icon="mail" title="Email" subtitle="Mail Hosting and SMTP Relay services held by this brand\u2019s customers"
      onRefresh=${() => Promise.all([list.reload(), overview.reload()])} refreshing=${list.loading && Boolean(list.data)} updatedAt=${updatedAt}>
      ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
      ${me && !opens && html`<${RecordRolesNote} me=${me} />`}

      <${StatStrip} cols=${5}>
        ${TILES.map((tile) => html`
          <${Stat} key=${tile.key} icon=${tile.icon} label=${tile.label} value=${loadingFirst ? undefined : counts[tile.key]} sub=${tile.sub}
            tone=${tile.tone} quiet=${!loadingFirst && !counts[tile.key]}
            loading=${loadingFirst} href=${tile.href} active=${tile.on(filters)} />
        `)}
      <//>

      <${Panel} flush=${true}>
        <${Toolbar}
          active=${chips}
          onReset=${isFiltered ? reset : undefined}
          count=${loadingFirst ? undefined : rows.length}
          countLabel=${rows.length === 1 ? 'service' : 'services'}
        >
          <${SearchField} value=${q} onChange=${(text) => update({ q: text })} debounce=${200} shortcut size="sm"
            placeholder="Domain, customer, server hostname or service ID" ariaLabel="Search email services" />
          <div class="mcsh-staff-toolbar__picks">
            <${Select} value=${kind} options=${KINDS} onChange=${(v) => update({ kind: v })} aria-label="Kind" class="mcsh-staff-pick" />
            <${Select} value=${state} options=${STATES} onChange=${(v) => update({ state: v })} aria-label="State" class="mcsh-staff-pick" />
          </div>
        <//>
        <${DataTable}
          loading=${list.loading}
          rows=${rows}
          emptyIcon="mail"
          emptyTitle=${isFiltered ? 'No email services match these filters' : 'No email services yet'}
          emptyBody=${isFiltered ? 'Clear a filter to widen the view.' : 'The first Mail Hosting or SMTP Relay order on the brand appears here.'}
          emptyAction=${isFiltered && html`<${Button} size="sm" variant="outline" onClick=${reset}>Clear filters<//>`}
          rowHref=${opens ? (t) => `/staff/mail/${t.id}` : undefined}
          stack=${true}
          columns=${[
            // The record's name and its number · kind · what is in use, then who holds it, its state, the plan in the record's words, since when.
            { key: 'service', label: 'Service', fill: true, render: (t) => {
              const n = (t.domains || []).length;
              return html`
                <div class="mcsh-staff-cell">
                  <${RowTitle}>${tenantTitle(t)}<//>
                  <${RowSub}>${[
                    `#${t.id}`,
                    kindLabel(t.kind),
                    `${ofQuota(seats(t), t.quota_mailboxes)} ${(Number(t.quota_mailboxes) || seats(t)) === 1 ? (t.kind === 'relay' ? 'credential' : 'mailbox') : (t.kind === 'relay' ? 'credentials' : 'mailboxes')}`,
                    n > 1 ? `${n} domains` : '',
                    t.org_service?.hostname,
                  ].filter(Boolean).join(' \u00b7 ')}<//>
                </div>`;
            } },
            { key: 'customer', label: 'Customer', render: (t) => (t.customer
              ? html`<${CustomerLink} customer=${t.customer} id=${t.customer.id} email=${t.customer.email} compact=${true} />`
              : html`<span class="mcsh-quiet">Brand\u2019s own</span>`) },
            { key: 'status', label: 'Status', shrink: true, render: (t) => html`
              <${Inline}>
                <${StatusPill} status=${t.status} />
                ${t.sending_frozen ? frozenPill('sm') : t.review_flag ? html`<${StatusPill} status="under_review" label="Review" size="sm" title="Bounce or complaint rate above the review threshold" />` : ''}
                ${atLimit(t) ? html`<${StatusPill} status="pending" label="At limit" size="sm" dot=${false} title="Nothing more fits the plan" />` : ''}
              <//>` },
            { key: 'plan', label: 'Plan', shrink: true, hideBelow: 'md', render: (t) => html`<span class="mcsh-staff-nowrap">${planWords(t)}</span>` },
            { key: 'created_at', label: 'Since', align: 'right', shrink: true, hideBelow: 'lg', render: (t) => html`<span title=${when(t.created_at)}>${dateOnly(t.created_at)}</span>` },
          ]}
        />
      <//>
    <//>
  `;
}

// ---------------------------------------------------------------- the record

// What the service holds, then its usage, then the log. The log is always the last tab.
const TABS = [
  { key: 'domains', label: 'Domains', icon: 'globe' },
  { key: 'mailboxes', label: 'Mailboxes', icon: 'inbox' },
  { key: 'credentials', label: 'SMTP credentials', icon: 'key' },
  { key: 'usage', label: 'Usage', icon: 'bar-chart' },
  { key: 'events', label: 'Delivery log', icon: 'activity' },
];

/** What each DNS record is for, written once for the checks column and the records dialog. */
const DNS = {
  ownership: { label: 'Owner', help: 'A TXT record carrying the verification token. It proves the customer controls the domain; nothing else is checked until it is there.' },
  mx: { label: 'MX', help: 'MX records send incoming mail to the brand\u2019s cluster. Without them the mailboxes on this domain receive nothing.' },
  spf: { label: 'SPF', help: 'A TXT record naming the cluster as a permitted sender. Receivers junk or reject mail from anywhere else.' },
  dkim: { label: 'DKIM', help: 'A CNAME publishing the signing key, so a receiver can check a message was not altered on the way.' },
  dmarc: { label: 'DMARC', help: 'A TXT record telling receivers what to do when SPF or DKIM fail, and where to send their reports.' },
};
const CHECKS = Object.keys(DNS);

function passing(d) {
  return CHECKS.filter((k) => d?.checks?.[k]).length;
}

/** The five checks as pills: found in the accent tone, missing in warn. */
function ChecksCell({ d }) {
  return html`
    <span class="mcsh-staff-nowrap" aria-label=${`${passing(d)} of ${CHECKS.length} DNS checks pass`}>
      ${CHECKS.map((k) => html`<${StatusPill} key=${k} status=${d.checks?.[k] ? 'verified' : 'pending'} label=${DNS[k].label} size="sm" title=${`${DNS[k].label}: ${d.checks?.[k] ? 'found' : 'not found'}`} />${' '}`)}
    </span>
  `;
}

function RecordSkeleton() {
  return html`
    <div class="mcsh-stack" aria-busy="true">
      <${SkeletonRows} rows=${1} height="5.5rem" panel=${false} />
      <${SkeletonRows} rows=${1} height="7rem" />
      <${SkeletonRows} rows=${1} height="14rem" />
    </div>
  `;
}

/** The DNS records the customer publishes, with what each is for and whether it has been found. */
function RecordsModal({ tenantId, domain: d, onClose }) {
  const recs = useLoad(() => staffApi.get(`mail/tenants/${tenantId}/domains/${d.id}/records`), [tenantId, d.id]);
  const rows = (recs.data?.records || []).map((r, i) => ({ ...r, id: i }));
  return html`
    <${StaffModal} title=${`DNS records for ${d.domain}`} subtitle="What the customer publishes at their registrar" icon="list" size="xl" onClose=${onClose}
      footer=${html`<${Button} variant="accent" onClick=${onClose}>Close<//>`}>
      <div class="mcsh-stack">
        ${recs.error && html`<${LoadError} message=${recs.error} onRetry=${recs.reload} />`}
        <${DataTable}
          loading=${recs.loading}
          rows=${rows}
          emptyIcon="list"
          emptyTitle="No records to publish"
          emptyBody="The cluster has not issued any for this domain."
          columns=${[
            { key: 'type', label: 'Record', shrink: true, render: (r) => html`
              <span class="mcsh-staff-nowrap">
                <code class="mcsh-staff-code">${r.type}</code>
                ${DNS[r.purpose] ? html`${DNS[r.purpose].label !== String(r.type).toUpperCase() ? html` <span class="mcsh-quiet mcsh-xs">${DNS[r.purpose].label}</span>` : ''} <${HelpTip} text=${DNS[r.purpose].help} label=${`What the ${DNS[r.purpose].label} record is for`} />` : ''}
              </span>` },
            { key: 'name', label: 'Name', shrink: true, render: (r) => html`<${CopyText} value=${r.name} label="Copy name" />` },
            { key: 'content', label: 'Value', fill: true, render: (r) => html`
              <code class="mcsh-staff-code mcsh-staff-code--wrap" title=${r.content}>${r.priority != null ? html`<span class="mcsh-quiet">${r.priority} </span>` : ''}${r.content}</code>
              <${CopyButton} value=${r.content} label="Copy value" />` },
            { key: 'found', label: 'Found', shrink: true, render: (r) => (r.purpose && d.checks
              ? html`<${StatusPill} status=${d.checks[r.purpose] ? 'verified' : 'pending'} label=${d.checks[r.purpose] ? 'Yes' : 'Not yet'} size="sm" />`
              : html`<span class="mcsh-quiet">\u2014</span>`) },
          ]}
        />
      </div>
    <//>
  `;
}

function AddDomainModal({ id, tenant, onClose, onAdded }) {
  const [domain, setDomain] = useState('');
  const [busy, setBusy] = useState(false);
  const clean = domain.trim().toLowerCase();
  const ok = /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(clean);
  const submit = async (e) => {
    e.preventDefault();
    if (!ok || busy) return;
    setBusy(true);
    try {
      await staffApi.post(`mail/tenants/${id}/domains`, { domain: clean });
      showToast(`${clean} added \u00b7 its DNS records are pending`);
      onAdded?.();
    } catch (err) {
      showToast(`Could not add ${clean} \u00b7 ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return html`
    <${StaffModal} title="Add a domain" subtitle=${tenantTitle(tenant)} icon="globe" size="sm" onClose=${onClose} busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-mail-domain" variant="accent" icon="plus" loading=${busy} disabled=${!ok}>Add domain<//>
      `}>
      <form id="staff-mail-domain" class="mcsh-stack" onSubmit=${submit}>
        <${Field} label="Domain" id="staff-mail-domain-name" required hint="The customer publishes its DNS records; Check DNS reads them back."
          error=${clean && !ok ? 'Not a domain name' : ''}>
          <${TextInput} maxlength="253" value=${domain} onChange=${setDomain} placeholder="example.com" mono autofocus disabled=${busy} autocomplete="off" spellcheck="false" />
        <//>
      </form>
    <//>
  `;
}

function DomainsTab({ id, tenant, refreshKey, onAdd, reload }) {
  const list = useLoad(() => staffApi.get(`mail/tenants/${id}/domains`), [id, refreshKey]);
  const { confirm, modal } = useStaffConfirm();
  const { busy, act } = useAct();
  const [records, setRecords] = useState(null);
  const rows = list.data?.items || [];
  const changed = () => { list.reload(); reload(); };

  const check = (d) => act(`check-${d.id}`, async () => {
    const out = await staffApi.post(`mail/tenants/${id}/domains/${d.id}/verify`);
    const ok = passing(out?.checks ? out : d);
    showToast(`${d.domain} checked \u00b7 ${ok === CHECKS.length ? `all ${CHECKS.length}` : `${ok} of ${CHECKS.length}`} DNS checks pass`);
    changed();
  }, `Could not check ${d.domain}`);
  const remove = async (d) => {
    const ok = await confirm({
      title: `Remove ${d.domain}?`,
      body: html`<p>Its mailboxes, aliases and credentials go with it, and mail to it stops. There is no undo.</p>`,
      confirmLabel: 'Remove domain',
      danger: true,
      icon: 'trash',
    });
    if (!ok) return;
    act(`rm-${d.id}`, async () => {
      await staffApi.delete(`mail/tenants/${id}/domains/${d.id}`);
      showToast(`${d.domain} removed`);
      changed();
    }, `Could not remove ${d.domain}`);
  };
  // Check first, the records it reads, then the one that ends the domain.
  const menuFor = (d) => [
    { label: 'Check DNS', icon: 'refresh-cw', hint: d.last_checked_at ? `Last checked ${ago(d.last_checked_at)}` : 'Never checked', onClick: () => check(d) },
    { label: 'DNS records\u2026', icon: 'list', hint: 'What the customer publishes', onClick: () => setRecords(d) },
    { separator: true },
    { label: 'Remove domain\u2026', icon: 'trash', danger: true, onClick: () => remove(d) },
  ];

  return html`
    <${Panel} icon="globe" title="Domains" subtitle=${allowed(rows.length, tenant.quota_domains)} flush=${true}>
      ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
      <${DataTable}
        loading=${list.loading}
        rows=${rows}
        emptyIcon="globe"
        emptyTitle="No domains yet"
        emptyBody="Add the customer\u2019s domain, then give them the DNS records to publish."
        emptyAction=${onAdd && html`<${Button} size="sm" variant="accent" icon="plus" onClick=${onAdd}>Add domain\u2026<//>`}
        columns=${[
          { key: 'domain', label: 'Domain', fill: true, render: (d) => html`
            <div class="mcsh-staff-cell">
              <${RowTitle}>${d.domain}<//>
              ${d.last_error
                ? html`<${RowSub} class="mcsh-staff-late" title=${d.last_error}>${d.last_error}<//>`
                : d.is_primary ? html`<${RowSub}>Primary<//>` : ''}
            </div>` },
          { key: 'status', label: 'Status', shrink: true, render: (d) => html`<${StatusPill} status=${d.status} />` },
          { key: 'checks', labelText: 'DNS', label: html`DNS <${HelpTip} text="Five records, read on every check: the ownership TXT, MX, SPF, DKIM and DMARC. DNS records\u2026 lists each with its value." label="What the DNS checks are" />`, shrink: true, hideBelow: 'md', render: (d) => html`<${ChecksCell} d=${d} />` },
          { key: 'checked', label: 'Checked', align: 'right', shrink: true, hideBelow: 'lg', render: (d) => (d.last_checked_at
            ? html`<span title=${when(d.last_checked_at)}>${ago(d.last_checked_at)}</span>`
            : html`<span class="mcsh-quiet">Never</span>`) },
          { key: 'actions', label: '', interactive: true, render: (d) => html`<${Menu} items=${menuFor(d)} ariaLabel=${`Actions for ${d.domain}`} disabled=${Boolean(busy)} />` },
        ]}
      />
      ${records && html`<${RecordsModal} tenantId=${id} domain=${records} onClose=${() => setRecords(null)} />`}
      ${modal}
    <//>
  `;
}

/** A password the API shows once: the address to sign in with and the secret, both copyable. */
function SecretModal({ secret, onClose }) {
  return html`
    <${StaffModal} title=${secret.title} subtitle=${secret.address} icon="key" size="sm" onClose=${onClose}
      footer=${html`<${Button} variant="accent" onClick=${onClose}>Close<//>`}>
      <div class="mcsh-stack">
        <${Callout} tone="warn" compact>Shown once and never again. Pass it to the customer through a channel you trust.<//>
        <${Facts} cols=${1} items=${[
          { label: secret.userLabel || 'Username', value: secret.address, mono: true, copy: true },
          { label: 'Password', value: secret.value, mono: true, copy: true },
        ]} />
      </div>
    <//>
  `;
}

function MailboxModal({ id, verified, onClose, onCreated }) {
  const [local, setLocal] = useState('');
  const [domainId, setDomainId] = useState(String(verified[0]?.id || ''));
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const part = local.trim().toLowerCase();
  const ok = /^[a-z0-9][a-z0-9._+-]*$/.test(part) && Boolean(domainId);
  const domainName = verified.find((d) => String(d.id) === domainId)?.domain || '';
  const submit = async (e) => {
    e.preventDefault();
    if (!ok || busy) return;
    setBusy(true);
    try {
      const out = await staffApi.post(`mail/tenants/${id}/mailboxes`, { domain_id: Number(domainId), local_part: part, display_name: name.trim() || null });
      showToast(`${out?.address || `${part}@${domainName}`} created`);
      onCreated?.(out);
    } catch (err) {
      showToast(`Could not create ${part}@${domainName} \u00b7 ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return html`
    <${StaffModal} title="Create a mailbox" subtitle=${part ? `${part}@${domainName}` : `@${domainName}`} icon="inbox" size="md" onClose=${onClose} busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-mail-mailbox" variant="accent" icon="plus" loading=${busy} disabled=${!ok}>Create mailbox<//>
      `}>
      <form id="staff-mail-mailbox" class="mcsh-stack" onSubmit=${submit}>
        <div class="mcsh-staff-grid mcsh-staff-grid--pair">
          <${Field} label="Name part" id="staff-mail-local" required error=${part && !ok && domainId ? 'Letters, digits, dots, dashes' : ''}>
            <${TextInput} maxlength="64" value=${local} onChange=${setLocal} placeholder="name" mono autofocus disabled=${busy} autocomplete="off" spellcheck="false" />
          <//>
          <${Field} label="Domain" id="staff-mail-mailbox-domain">
            <${Select} value=${domainId} options=${verified.map((d) => ({ value: String(d.id), label: `@${d.domain}` }))} onChange=${setDomainId} disabled=${busy} aria-label="Domain" />
          <//>
        </div>
        <${Field} label="Display name" id="staff-mail-display" optional hint="What recipients see beside the address">
          <${TextInput} value=${name} onChange=${setName} maxlength="100" disabled=${busy} />
        <//>
        <${Callout} tone="info" compact>The password is generated and shown once after the mailbox is created.<//>
      </form>
    <//>
  `;
}

function QuotaModal({ id, mailbox: m, onClose, onDone }) {
  const [gb, setGb] = useState(String(Math.max(1, Math.round(Number(m.quota_bytes || 0) / 1024 ** 3))));
  const [busy, setBusy] = useState(false);
  const n = Number(gb);
  const ok = Number.isFinite(n) && n > 0;
  const used = Number(m.used_bytes || 0);
  const below = ok && n * 1024 ** 3 < used;
  const submit = async (e) => {
    e.preventDefault();
    if (!ok || busy) return;
    setBusy(true);
    try {
      await staffApi.patch(`mail/tenants/${id}/mailboxes/${m.id}/quota`, { quota_bytes: Math.round(n * 1024 ** 3) });
      showToast(`${m.address} quota set to ${n} GB`);
      onDone?.();
    } catch (err) {
      showToast(`Could not change the quota of ${m.address} \u00b7 ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return html`
    <${StaffModal} title="Change quota" subtitle=${m.address} icon="database" size="sm" onClose=${onClose} busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-mail-quota" variant="accent" icon="save" loading=${busy} disabled=${!ok}>Set quota<//>
      `}>
      <form id="staff-mail-quota" class="mcsh-stack" onSubmit=${submit}>
        <${Field} label="Quota in GB" id="staff-mail-quota-gb" required
          hint=${below ? `Smaller than the ${bytes(used)} already stored. The mailbox freezes until it is back under quota.` : `Using ${bytes(used)} now`}>
          <${TextInput} type="number" min="1" step="1" max="8589934591" value=${gb} onChange=${setGb} autofocus disabled=${busy} />
        <//>
      </form>
    <//>
  `;
}

/** "Chrome on macOS" from a webmail session's user agent; the raw string is the cell's tooltip. */
function sessionDevice(ua) {
  const d = describeDevice(ua);
  if (d.browser && d.os) return `${d.browser} on ${d.os}`;
  return d.browser || d.os || 'Unknown device';
}

/** The browsers signed in to the webmail as one mailbox, each ended on its own or all at once. */
function WebmailSessionsModal({ id, mailbox: m, onClose }) {
  const list = useLoad(() => staffApi.get(`mail/tenants/${id}/mailboxes/${m.id}/sessions`), [id, m.id]);
  const { confirm, modal } = useStaffConfirm();
  const { busy, act } = useAct();
  const rows = list.data?.items || [];

  const end = async (s) => {
    const device = sessionDevice(s.user_agent);
    const ok = await confirm({
      title: 'End this webmail session?',
      body: html`<p>This signs ${device}${s.ip ? ` at ${s.ip}` : ''} out of the webmail. It has to sign in again.</p>`,
      confirmLabel: 'End session',
      danger: true,
      icon: 'log-out',
    });
    if (!ok) return;
    act(`end-${s.id}`, async () => {
      await staffApi.delete(`mail/tenants/${id}/mailboxes/${m.id}/sessions/${s.id}`);
      showToast(`${device} signed out of the webmail`);
    }, 'Could not end the session').finally(list.reload);
  };
  const endAll = async () => {
    const ok = await confirm({
      title: 'Sign out everywhere?',
      body: html`<p>This signs out every browser signed in to the webmail as ${m.address}. Mail apps that use the password or an app password keep working.</p>`,
      confirmLabel: 'Sign out everywhere',
      danger: true,
      icon: 'log-out',
    });
    if (!ok) return;
    act('end-all', async () => {
      await staffApi.delete(`mail/tenants/${id}/mailboxes/${m.id}/sessions`);
      showToast(`${m.address} signed out of the webmail everywhere`);
    }, 'Could not sign out everywhere').finally(list.reload);
  };

  return html`
    <${StaffModal} title="Webmail sessions" subtitle=${m.address} icon="monitor" size="xl" onClose=${onClose}
      footer=${html`
        <${Button} onClick=${onClose}>Close<//>
        <${Button} variant="danger" icon="log-out" loading=${busy === 'end-all'}
          disabled=${Boolean(busy) || (list.loading && !list.data) || (!list.error && Boolean(list.data) && rows.length === 0)}
          onClick=${endAll}>Sign out everywhere\u2026<//>
      `}>
      <div class="mcsh-stack">
        <p class="mcsh-quiet mcsh-xs">Resetting the password, changing two-factor login or disabling the mailbox also signs it out everywhere.</p>
        ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
        <${DataTable}
          loading=${list.loading}
          rows=${rows}
          emptyIcon="monitor"
          emptyTitle="No one is signed in to the webmail"
          emptyBody="A browser that signs in with this mailbox\u2019s address and password shows up here."
          columns=${[
            { key: 'device', label: 'Device', fill: true, render: (s) => html`<${RowTitle} title=${s.user_agent || undefined}>${sessionDevice(s.user_agent)}<//>` },
            { key: 'ip', label: 'IP', shrink: true, render: (s) => html`<code class="mcsh-staff-code">${s.ip || '\u2014'}</code>` },
            { key: 'last_used_at', label: 'Last used', shrink: true, render: (s) => html`<span class="mcsh-staff-nowrap" title=${when(s.last_used_at)}>${ago(s.last_used_at)}</span>` },
            { key: 'created_at', label: 'Started', shrink: true, render: (s) => html`<span class="mcsh-staff-nowrap" title=${when(s.created_at)}>${dateOnly(s.created_at)}</span>` },
            { key: 'actions', label: '', align: 'right', interactive: true, render: (s) => html`<${Button} size="sm" icon="log-out" loading=${busy === `end-${s.id}`} disabled=${Boolean(busy)} onClick=${() => end(s)}>End\u2026<//>` },
          ]}
        />
      </div>
    <//>
    ${modal}
  `;
}

function MailboxesTab({ id, tenant, reload }) {
  const list = useLoad(() => staffApi.get(`mail/tenants/${id}/mailboxes`), [id]);
  const domains = useLoad(() => staffApi.get(`mail/tenants/${id}/domains`).catch(() => ({ items: [] })), [id]);
  const verified = (domains.data?.items || []).filter((d) => d.status === 'verified');
  const { confirm, modal } = useStaffConfirm();
  const { busy, act } = useAct();
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState(null);
  const [quotaFor, setQuotaFor] = useState(null);
  const [sessionsFor, setSessionsFor] = useState(null);
  const rows = list.data?.items || [];
  const full = Number(tenant.quota_mailboxes) > 0 && rows.length >= Number(tenant.quota_mailboxes);
  const changed = () => { list.reload(); reload(); };

  const resetPassword = async (m) => {
    const ok = await confirm({
      title: `Reset the password for ${m.address}?`,
      body: html`<p>Every mail client signed in as this mailbox stops working until it has the new password. This also signs the mailbox out of the webmail everywhere. The console shows the new password once.</p>`,
      confirmLabel: 'Reset password',
      icon: 'key',
    });
    if (!ok) return;
    act(`pw-${m.id}`, async () => {
      const out = await staffApi.post(`mail/tenants/${id}/mailboxes/${m.id}/password`, {});
      setSecret({ title: 'Password reset', address: m.address, value: out?.password });
      showToast(`Password reset for ${m.address}`);
      changed();
    }, `Could not reset the password for ${m.address}`);
  };
  const toggle = (m) => {
    const on = m.status !== 'active';
    act(`on-${m.id}`, async () => {
      await staffApi.patch(`mail/tenants/${id}/mailboxes/${m.id}/enabled`, { enabled: on });
      showToast(on ? `${m.address} enabled` : `${m.address} disabled \u00b7 signed out of the webmail, and it cannot sign in or receive until enabled`);
      changed();
    }, `Could not ${on ? 'enable' : 'disable'} ${m.address}`);
  };
  const remove = async (m) => {
    const ok = await confirm({
      title: `Delete ${m.address}?`,
      body: html`<p>Every message in it is destroyed now. There is no retention window and no undo.</p>`,
      confirmLabel: 'Delete mailbox',
      danger: true,
      icon: 'trash',
    });
    if (!ok) return;
    act(`rm-${m.id}`, async () => {
      await staffApi.delete(`mail/tenants/${id}/mailboxes/${m.id}`);
      showToast(`${m.address} deleted`);
      changed();
    }, `Could not delete ${m.address}`);
  };
  const menuFor = (m) => [
    { label: 'Reset password\u2026', icon: 'key', onClick: () => resetPassword(m) },
    { label: 'Webmail sessions\u2026', icon: 'monitor', hint: 'Browsers signed in to the webmail', onClick: () => setSessionsFor(m) },
    { label: 'Change quota\u2026', icon: 'database', onClick: () => setQuotaFor(m) },
    m.status === 'active' && { label: 'Disable mailbox', icon: 'power-off', hint: 'No sign-in, no delivery', onClick: () => toggle(m) },
    m.status === 'disabled' && { label: 'Enable mailbox', icon: 'power', onClick: () => toggle(m) },
    { separator: true },
    { label: 'Delete mailbox\u2026', icon: 'trash', danger: true, onClick: () => remove(m) },
  ];

  return html`
    <div class="mcsh-stack">
      <${Panel} icon="inbox" title="Mailboxes" flush=${true}
        subtitle=${domains.data && !verified.length ? `${allowed(rows.length, tenant.quota_mailboxes)} \u00b7 no verified domain yet, and a mailbox needs one. Check DNS on the Domains tab` : allowed(rows.length, tenant.quota_mailboxes)}
        action=${html`<${Button} size="sm" variant="accent" icon="plus" disabled=${Boolean(busy) || !verified.length || full}
          title=${!verified.length ? 'Verify a domain first' : full ? 'The plan has no room for another mailbox' : undefined}
          onClick=${() => setCreating(true)}>Create mailbox\u2026<//>`}>
        ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
        <${DataTable}
          loading=${list.loading}
          rows=${rows}
          emptyIcon="inbox"
          emptyTitle="No mailboxes yet"
          emptyBody=${verified.length ? 'Create the first one; its password is shown once.' : 'A mailbox needs a verified domain first.'}
          emptyAction=${verified.length > 0 && !full && html`<${Button} size="sm" variant="accent" icon="plus" onClick=${() => setCreating(true)}>Create mailbox\u2026<//>`}
          columns=${[
            { key: 'address', label: 'Mailbox', fill: true, render: (m) => html`
              <div class="mcsh-staff-cell">
                <${RowTitle}>${m.address}<//>
                ${m.display_name && html`<${RowSub}>${m.display_name}<//>`}
              </div>` },
            { key: 'status', label: 'Status', shrink: true, render: (m) => html`<${StatusPill} status=${m.status === 'frozen' ? 'suspended' : m.status} label=${m.status === 'frozen' ? 'Frozen' : undefined} title=${m.frozen_reason || undefined} />` },
            { key: 'storage', label: 'Storage', shrink: true, hideBelow: 'md', render: (m) => html`
              <div class="mcsh-staff-cell">
                <span>${bytes(m.used_bytes || 0)} <span class="mcsh-quiet">of ${bytes(m.quota_bytes)}</span></span>
                <${Meter} value=${m.used_bytes || 0} max=${m.quota_bytes} label=${`${m.address} storage`} />
              </div>` },
            { key: 'signin', label: 'Sign-in', shrink: true, hideBelow: 'lg', render: (m) => html`<span class="mcsh-quiet mcsh-xs">${[m.totp_enabled ? 'Two-factor on' : 'Password only', Number(m.app_passwords) > 0 ? `${m.app_passwords} app password${Number(m.app_passwords) === 1 ? '' : 's'}` : ''].filter(Boolean).join(' \u00b7 ')}</span>` },
            { key: 'actions', label: '', align: 'right', interactive: true, render: (m) => html`<${Menu} items=${menuFor(m)} ariaLabel=${`Actions for ${m.address}`} disabled=${Boolean(busy)} />` },
          ]}
        />
      <//>
      ${creating && html`<${MailboxModal} id=${id} verified=${verified} onClose=${() => setCreating(false)}
        onCreated=${(out) => { setCreating(false); if (out?.password) setSecret({ title: 'Mailbox created', address: out.address, value: out.password }); changed(); }} />`}
      ${quotaFor && html`<${QuotaModal} id=${id} mailbox=${quotaFor} onClose=${() => setQuotaFor(null)} onDone=${() => { setQuotaFor(null); changed(); }} />`}
      ${sessionsFor && html`<${WebmailSessionsModal} id=${id} mailbox=${sessionsFor} onClose=${() => setSessionsFor(null)} />`}
      ${secret && html`<${SecretModal} secret=${secret} onClose=${() => setSecret(null)} />`}
      ${modal}
    </div>
  `;
}

function CredentialModal({ id, verified, onClose, onCreated }) {
  const [label, setLabel] = useState('');
  const [domainId, setDomainId] = useState(String(verified[0]?.id || ''));
  const [busy, setBusy] = useState(false);
  const domainName = verified.find((d) => String(d.id) === domainId)?.domain || '';
  const slug = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'relay';
  const ok = Boolean(domainId);
  const submit = async (e) => {
    e.preventDefault();
    if (!ok || busy) return;
    setBusy(true);
    try {
      const out = await staffApi.post(`mail/tenants/${id}/credentials`, { domain_id: Number(domainId), label: label.trim() || 'relay' });
      showToast(`Credential ${out?.address || `${slug}@${domainName}`} created`);
      onCreated?.(out);
    } catch (err) {
      showToast(`Could not create credential ${slug}@${domainName} \u00b7 ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return html`
    <${StaffModal} title="Create an SMTP credential" subtitle=${`${slug}@${domainName}`} icon="key" size="md" onClose=${onClose} busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-mail-credential" variant="accent" icon="plus" loading=${busy} disabled=${!ok}>Create credential<//>
      `}>
      <form id="staff-mail-credential" class="mcsh-stack" onSubmit=${submit}>
        <div class="mcsh-staff-grid mcsh-staff-grid--pair">
          <${Field} label="Label" id="staff-mail-cred-label" hint="Names the sender; it becomes the username">
            <${TextInput} value=${label} onChange=${setLabel} placeholder="shop-backend" maxlength="60" autofocus disabled=${busy} autocomplete="off" />
          <//>
          <${Field} label="Domain" id="staff-mail-cred-domain">
            <${Select} value=${domainId} options=${verified.map((d) => ({ value: String(d.id), label: `@${d.domain}` }))} onChange=${setDomainId} disabled=${busy} aria-label="Domain" />
          <//>
        </div>
        <${Callout} tone="info" compact>The password is generated and shown once after the credential is created.<//>
      </form>
    <//>
  `;
}

function CredentialsTab({ id, tenant, reload }) {
  const list = useLoad(() => staffApi.get(`mail/tenants/${id}/credentials`), [id]);
  const domains = useLoad(() => staffApi.get(`mail/tenants/${id}/domains`).catch(() => ({ items: [] })), [id]);
  const verified = (domains.data?.items || []).filter((d) => d.status === 'verified');
  const { confirm, modal } = useStaffConfirm();
  const { busy, act } = useAct();
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState(null);
  const rows = list.data?.items || [];
  const smtp = list.data?.smtp?.smtp || tenant.hostnames?.smtp || tenant.cluster?.hostnames?.smtp;
  const full = Number(tenant.quota_mailboxes) > 0 && rows.length >= Number(tenant.quota_mailboxes);
  const changed = () => { list.reload(); reload(); };

  const rotate = async (c) => {
    const ok = await confirm({
      title: `Rotate the password for ${c.address}?`,
      body: html`<p>Anything sending with the current password is refused until it is updated. The new one is shown once.</p>`,
      confirmLabel: 'Rotate password',
      icon: 'rotate-cw',
    });
    if (!ok) return;
    act(`rot-${c.id}`, async () => {
      const out = await staffApi.post(`mail/tenants/${id}/credentials/${c.id}/rotate`);
      setSecret({ title: 'Password rotated', address: c.address, value: out?.password });
      showToast(`Password rotated for ${c.address}`);
      changed();
    }, `Could not rotate the password for ${c.address}`);
  };
  const toggle = (c) => {
    const on = c.status !== 'active';
    act(`on-${c.id}`, async () => {
      await staffApi.patch(`mail/tenants/${id}/credentials/${c.id}/enabled`, { enabled: on });
      showToast(on ? `${c.address} enabled` : `${c.address} disabled \u00b7 nothing can send with it until enabled`);
      changed();
    }, `Could not ${on ? 'enable' : 'disable'} ${c.address}`);
  };
  const remove = async (c) => {
    const ok = await confirm({
      title: `Delete ${c.address}?`,
      body: html`<p>Anything authenticating with it stops sending at once. There is no undo.</p>`,
      confirmLabel: 'Delete credential',
      danger: true,
      icon: 'trash',
    });
    if (!ok) return;
    act(`rm-${c.id}`, async () => {
      await staffApi.delete(`mail/tenants/${id}/credentials/${c.id}`);
      showToast(`${c.address} deleted`);
      changed();
    }, `Could not delete ${c.address}`);
  };
  const menuFor = (c) => [
    { label: 'Rotate password\u2026', icon: 'rotate-cw', onClick: () => rotate(c) },
    c.status === 'active'
      ? { label: 'Disable credential', icon: 'power-off', hint: 'Sending with it is refused', onClick: () => toggle(c) }
      : { label: 'Enable credential', icon: 'power', onClick: () => toggle(c) },
    { separator: true },
    { label: 'Delete credential\u2026', icon: 'trash', danger: true, onClick: () => remove(c) },
  ];

  return html`
    <div class="mcsh-stack">
      <${Panel} icon="key" title="SMTP credentials" flush=${true}
        subtitle=${domains.data && !verified.length ? `${allowed(rows.length, tenant.quota_mailboxes)} \u00b7 no verified domain yet, and a credential needs one. Check DNS on the Domains tab` : allowed(rows.length, tenant.quota_mailboxes)}
        help=${smtp ? `Each credential is one sender. Their systems sign in to ${smtp} with the username and password.` : 'Each credential is one sender, with its own username and password.'}
        action=${html`<${Button} size="sm" variant="accent" icon="plus" disabled=${Boolean(busy) || !verified.length || full}
          title=${!verified.length ? 'Verify a domain first' : full ? 'The plan has no room for another credential' : undefined}
          onClick=${() => setCreating(true)}>Create credential\u2026<//>`}>
        ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
        <${DataTable}
          loading=${list.loading}
          rows=${rows}
          emptyIcon="key"
          emptyTitle="No credentials yet"
          emptyBody=${verified.length ? 'Create the first one; its password is shown once.' : 'A credential needs a verified domain first.'}
          emptyAction=${verified.length > 0 && !full && html`<${Button} size="sm" variant="accent" icon="plus" onClick=${() => setCreating(true)}>Create credential\u2026<//>`}
          columns=${[
            { key: 'address', label: 'Username', fill: true, render: (c) => html`
              <div class="mcsh-staff-cell">
                <${RowTitle}>${c.address}<//>
                ${c.display_name && c.display_name !== c.address && html`<${RowSub}>${c.display_name}<//>`}
              </div>` },
            { key: 'status', label: 'Status', shrink: true, render: (c) => html`<${StatusPill} status=${c.status} />` },
            { key: 'password', label: 'Password set', shrink: true, hideBelow: 'md', render: (c) => (c.password_set_at ? html`<span title=${when(c.password_set_at)}>${ago(c.password_set_at)}</span>` : html`<span class="mcsh-quiet">\u2014</span>`) },
            { key: 'created', label: 'Created', align: 'right', shrink: true, hideBelow: 'lg', render: (c) => html`<span title=${when(c.created_at)}>${dateOnly(c.created_at)}</span>` },
            { key: 'actions', label: '', align: 'right', interactive: true, render: (c) => html`<${Menu} items=${menuFor(c)} ariaLabel=${`Actions for ${c.address}`} disabled=${Boolean(busy)} />` },
          ]}
        />
      <//>
      ${creating && html`<${CredentialModal} id=${id} verified=${verified} onClose=${() => setCreating(false)}
        onCreated=${(out) => { setCreating(false); if (out?.password) setSecret({ title: 'Credential created', address: out.address, value: out.password }); changed(); }} />`}
      ${secret && html`<${SecretModal} secret=${secret} onClose=${() => setSecret(null)} />`}
      ${modal}
    </div>
  `;
}

/** A delivery event's category as one pill: what happened, in the tone it deserves. */
const EVENT_PILL = {
  delivered: ['completed', 'Delivered'],
  accepted: ['queued', 'Accepted'],
  deferred: ['pending', 'Deferred'],
  bounced: ['failed', 'Bounced'],
  complaint: ['failed', 'Complaint'],
  rejected: ['rejected', 'Rejected'],
};

function EventsTab({ id }) {
  const list = useLoad(() => staffApi.get(`mail/tenants/${id}/events?limit=100`), [id]);
  const rows = list.data?.items || [];
  return html`
    <${Panel} icon="activity" title="Delivery log" subtitle=${rows.length ? `The last ${rows.length} events, newest first` : 'What the cluster did with each message'} flush=${true}>
      ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
      <${DataTable}
        loading=${list.loading}
        rows=${rows}
        emptyIcon="activity"
        emptyTitle="No delivery events yet"
        emptyBody="Every message accepted, delivered, deferred or bounced by the cluster lands here."
        columns=${[
          // The message (to whom, from whom), what happened to it, the receiver's words, when.
          { key: 'recipient', label: 'Message', fill: true, render: (e) => html`
            <div class="mcsh-staff-cell">
              <${RowTitle} class="mcsh-mono" title=${e.recipient || ''}>${e.recipient || '\u2014'}<//>
              <${RowSub} mono>${e.sender ? `from ${e.sender}` : ''}<//>
            </div>` },
          { key: 'category', label: 'Event', shrink: true, render: (e) => {
            const [status, text] = EVENT_PILL[e.category] || [e.category || e.event_type, undefined];
            return html`<${StatusPill} status=${status} label=${text} title=${e.event_type || undefined} />`;
          } },
          { key: 'response', label: 'Response', hideBelow: 'lg', render: (e) => (e.response
            ? html`<span class="mcsh-quiet mcsh-xs mcsh-staff-preview mcsh-staff-preview--short" title=${e.response}>${e.response}</span>`
            : html`<span class="mcsh-quiet">\u2014</span>`) },
          { key: 'when', label: 'When', align: 'right', shrink: true, render: (e) => html`<span title=${when(e.occurred_at)}>${ago(e.occurred_at)}</span>` },
        ]}
      />
    <//>
  `;
}

function UsageTab({ id, tenant }) {
  const usage = useLoad(() => staffApi.get(`mail/tenants/${id}/usage`), [id]);
  const u = usage.data || {};
  const days = u.series || [];
  const sum = (k) => days.reduce((n, d) => n + Number(d[k] || 0), 0);
  const limits = u.limits;
  const loading = usage.loading && !usage.data;
  return html`
    <div class="mcsh-stack">
      ${usage.error && html`<${LoadError} message=${usage.error} onRetry=${usage.reload} />`}
      <${StatStrip} cols=${4}>
        <${Stat} icon="send" tone="mem" label="Sent" value=${num(sum('sent'))} sub="Last 30 days" loading=${loading} />
        <${Stat} icon="check-check" tone="accent" label="Delivered" value=${num(sum('delivered'))} sub="Last 30 days" loading=${loading} />
        <${Stat} icon="alert-triangle" tone=${sum('bounced') ? 'warn' : 'muted'} label="Bounced" value=${num(sum('bounced'))} sub="Last 30 days" loading=${loading} />
        <${Stat} icon="flag" tone=${sum('complaints') ? 'danger' : 'muted'} label="Complaints" value=${num(sum('complaints'))} sub="Last 30 days" loading=${loading} />
      <//>
      ${limits && html`
        <${Panel} icon="gauge" title="Plan limits" subtitle="What the relay plan includes and where the service stands this month">
          <${Facts} cols=${3} items=${[
            { label: 'Sent this month', value: html`<strong>${num(limits.month_to_date_sent)}</strong>${limits.monthly_allowance ? html` <span class="mcsh-quiet">of ${num(limits.monthly_allowance)}</span>` : ''}` },
            { label: 'Plan', value: `${num(limits.monthly_messages)} messages a month${limits.quota_buffer_pct ? ` + ${limits.quota_buffer_pct}% buffer` : ''}`, help: limits.quota_buffer_pct ? 'A paid plan may run past its quota by the buffer before sending stops.' : 'A free-tier plan stops at its quota.' },
            { label: 'Remaining', value: limits.remaining == null ? 'No cap' : num(limits.remaining) },
            { label: 'Hourly ceiling', value: `${num(limits.rate_per_hour)} an hour`, help: 'Set by the platform and raised in steps as the sending record grows.' },
            limits.hourly_limit_next ? { label: 'Next step', value: `${num(limits.hourly_limit_next)} an hour`, title: limits.hourly_limit_since ? `Current ceiling since ${when(limits.hourly_limit_since)}` : undefined } : null,
            { label: 'Dedicated IPs', value: Number(limits.dedicated_ip_count) > 0 ? String(limits.dedicated_ip_count) : limits.dedicated_ip_addon_eligible ? 'None \u00b7 eligible' : 'None' },
          ]} />
        <//>
      `}
      <${Panel} icon="bar-chart" title="Sent per day" subtitle="Last 30 days">
        ${loading
          ? html`<${SkeletonRows} rows=${1} height="72px" panel=${false} />`
          : days.length
            ? html`<${Bars} values=${days.map((d) => Number(d.sent || 0))} labels=${days.map((d) => d.day)} format=${(v) => num(v)} />`
            : html`<p class="mcsh-quiet mcsh-sm">Nothing sent in the last 30 days.</p>`}
      <//>
      <${Panel} icon="calendar" title="By day" flush=${true}>
        <${DataTable}
          loading=${loading}
          rows=${days.map((d) => ({ ...d, id: d.day })).reverse()}
          emptyIcon="bar-chart"
          emptyTitle="No usage yet"
          emptyBody="A row appears for each day the service sends."
          columns=${[
            { key: 'day', label: 'Day', fill: true, render: (d) => dateOnly(d.day) },
            { key: 'sent', label: 'Sent', align: 'num', shrink: true, render: (d) => num(d.sent || 0) },
            { key: 'delivered', label: 'Delivered', align: 'num', shrink: true, render: (d) => num(d.delivered || 0) },
            { key: 'deferred', label: 'Deferred', align: 'num', shrink: true, hideBelow: 'md', render: (d) => (Number(d.deferred) ? num(d.deferred) : html`<span class="mcsh-quiet">0</span>`) },
            { key: 'bounced', label: 'Bounced', align: 'num', shrink: true, render: (d) => (Number(d.bounced) ? html`<span class="mcsh-staff-late">${num(d.bounced)}</span>` : html`<span class="mcsh-quiet">0</span>`) },
            { key: 'complaints', label: 'Complaints', align: 'num', shrink: true, hideBelow: 'md', render: (d) => (Number(d.complaints) ? html`<span class="mcsh-staff-late">${num(d.complaints)}</span>` : html`<span class="mcsh-quiet">0</span>`) },
          ]}
        />
      <//>
    </div>
  `;
}

/**
 * What needs a person now, once: sending frozen (and why, and that only the
 * platform lifts it), flagged for review, the service suspended, a relay out
 * of allowance. One callout, one line each with the place that shows more.
 */
function Flags({ tenant: t, onTab }) {
  const flags = [];
  const note = t.reputation_note ? t.reputation_note.replace(/^(auto-frozen|flagged):\s*/i, '').replace(/[.\s]+$/, '').replace(/^\w/, (m) => m.toUpperCase()) : '';
  if (t.sending_frozen) {
    flags.push({
      tone: 'danger', icon: 'pause', title: 'Sending is frozen',
      text: `${note || 'The bounce or complaint rate crossed the platform\u2019s threshold'}. Only platform operations can lift it; the customer was not told automatically.`,
      action: { label: 'Delivery log', key: 'events' },
    });
  } else if (t.review_flag) {
    flags.push({ tone: 'warn', icon: 'eye', title: 'Flagged for review', text: `${note ? `${note}. ` : ''}Sending continues; the platform freezes it if the rate keeps climbing.`, action: { label: 'Delivery log', key: 'events' } });
  }
  if (t.status === 'suspended') flags.push({ tone: 'danger', icon: 'pause', text: 'Service suspended, so nothing signs in and nothing is sent until the order is unsuspended', action: t.org_service_id ? { label: 'Order', href: `/staff/orders/${t.org_service_id}` } : null });
  const limits = t.limits;
  if (limits?.sending_stopped) flags.push({ tone: 'danger', icon: 'send', text: `Monthly allowance used up \u00b7 ${num(limits.month_to_date_sent)} of ${num(limits.monthly_allowance)} sent; sending resumes on the 1st or with a bigger plan`, action: { label: 'Usage', key: 'usage' } });
  else if (limits?.over_quota) flags.push({ tone: 'warn', icon: 'send', text: `Past the plan\u2019s ${num(limits.monthly_messages)} messages this month; the ${limits.quota_buffer_pct}% buffer is carrying it`, action: { label: 'Usage', key: 'usage' } });
  if (!flags.length) return null;

  const one = flags.length === 1;
  const tone = flags.some((f) => f.tone === 'danger') ? 'danger' : 'warn';
  const act = (f) => {
    if (!f.action) return null;
    if (f.action.href) return html`<${Button} size="sm" variant="quiet" iconRight="chevron-right" href=${f.action.href}>${f.action.label}<//>`;
    return html`<${Button} size="sm" variant="quiet" iconRight="chevron-right" onClick=${() => onTab(f.action.key)}>${f.action.label}<//>`;
  };
  return html`
    <${Callout} tone=${tone} icon=${one ? flags[0].icon : 'alert-triangle'} title=${one ? flags[0].title : 'Needs attention'} actions=${one ? act(flags[0]) : undefined}>
      ${one
        ? flags[0].text
        : flags.map((f) => html`
          <div key=${f.text} class="mcsh-staff-flag">
            ${iconNode(f.icon, 14)}<span>${f.title ? `${f.title}. ${f.text}` : f.text}</span>
            <div>${act(f)}</div>
          </div>
        `)}
    <//>
  `;
}

export function StaffMailTenantPage({ id }) {
  const me = useMe();
  // A role the record refuses gets the explanation, not the API's 403.
  const refused = Boolean(me) && !opensRecords(me);
  const summary = useLoad(() => (refused ? Promise.resolve(null) : staffApi.get(`mail/tenants/${id}`)), [id, refused]);
  const t = summary.data;
  const isRelay = t?.kind === 'relay';
  const [tab, setTab] = useTab(TABS, 'domains');
  const [adding, setAdding] = useState(false);
  const [domainsKey, setDomainsKey] = useState(0);
  const title = t ? tenantTitle(t) : '';
  const [updatedAt, setUpdatedAt] = useState(null);
  useEffect(() => { if (t) setUpdatedAt(new Date()); }, [t]);

  // The palette's "Recent records": once the service has a name to show.
  useEffect(() => {
    if (t) rememberRecord({ path: `/staff/mail/${id}`, label: title, kind: 'mail', hint: `${kindLabel(t.kind)}${t.customer?.email ? ` \u00b7 ${t.customer.email}` : ''}` });
  }, [t?.id, title]);

  const back = { href: '/staff/mail', label: 'Email' };
  if (refused) {
    return html`
      <${StaffPage} icon="mail" title="Email service" subtitle=${`Service #${id}`} back=${back}>
        <${RecordRolesNote} me=${me} />
      <//>
    `;
  }
  if (summary.error) return html`<${StaffPage} icon="mail" title="Email service" back=${back}><${LoadError} message=${summary.error} onRetry=${summary.reload} /><//>`;
  if (!t) return html`<${StaffPage} icon="mail" title="Email service" back=${back}><${RecordSkeleton} /><//>`;

  // A hosting service has mailboxes, a relay has credentials; a link to the other tab lands on Domains.
  const tabs = TABS.filter((x) => x.key !== (isRelay ? 'mailboxes' : 'credentials'));
  const current = tabs.some((x) => x.key === tab) ? tab : 'domains';
  const c = t.counts || {};
  const domainRows = (t.domains || []).filter((d) => d && typeof d === 'object');
  const pendingDomains = domainRows.filter((d) => d.status === 'pending').length;
  const domainsFull = Number(t.quota_domains) > 0 && Number(c.domains || 0) >= Number(t.quota_domains);
  const seatsFull = Number(t.quota_mailboxes) > 0 && seats(t) >= Number(t.quota_mailboxes);
  const limits = t.limits || {};
  const sent = Number(t.month_to_date_sent ?? limits.month_to_date_sent ?? 0);
  const allowance = Number(limits.monthly_allowance ?? t.monthly_allowance ?? t.quota_messages_month ?? 0);
  const storagePct = Number(t.quota_storage_bytes) > 0 ? (Number(t.used_bytes || 0) / Number(t.quota_storage_bytes)) * 100 : 0;
  const here = (key) => `/staff/mail/${id}?tab=${key}`;
  const smtp = t.hostnames?.smtp || t.cluster?.hostnames?.smtp;
  const imap = t.hostnames?.imap || t.cluster?.hostnames?.imap;

  // Nothing here acts on the service itself (the platform freezes and lifts); the menu is where to go from here.
  const menu = [
    t.customer && { label: 'Open customer', icon: 'user', hint: t.customer.email, href: customerHref(t.customer.id) },
    t.org_service_id && { label: 'Open order', icon: 'package', hint: t.service?.hostname || `Order #${t.org_service_id}`, href: `/staff/orders/${t.org_service_id}` },
  ].filter(Boolean);

  return html`
    <${StaffPage}
      icon="mail"
      title=${title}
      badge=${t.sending_frozen ? frozenPill() : html`<${StatusPill} status=${t.status} />`}
      meta=${[
        html`Service <${IdChip} value=${t.id} prefix="#" copy />`,
        t.customer ? html`<${CustomerLink} customer=${t.customer} id=${t.customer.id} email=${t.customer.email} compact=${true} />` : 'Brand\u2019s own',
        html`<span title=${when(t.created_at)}>since ${dateOnly(t.created_at)}</span>`,
        kindLabel(t.kind),
        t.label && firstDomain(t) ? firstDomain(t) : '',
      ]}
      back=${back}
      onRefresh=${summary.reload}
      refreshing=${summary.loading}
      updatedAt=${updatedAt}
      actions=${html`
        <${Button} size="sm" variant="accent" icon="plus" disabled=${domainsFull} title=${domainsFull ? `The plan allows ${t.quota_domains} domain${Number(t.quota_domains) === 1 ? '' : 's'}` : 'Add a domain on the customer\u2019s behalf'} onClick=${() => setAdding(true)}>Add domain\u2026<//>
        ${menu.length > 0 && html`<${Menu} items=${menu} ariaLabel="More service actions" variant="ghost" />`}
      `}
    >
      ${adding && html`<${AddDomainModal} id=${id} tenant=${t} onClose=${() => setAdding(false)} onAdded=${() => { setAdding(false); setDomainsKey((k) => k + 1); summary.reload(); if (current !== 'domains') setTab('domains'); }} />`}

      <${Flags} tenant=${t} onTab=${setTab} />

      <${StatStrip} cols=${4}>
        ${isRelay ? html`
          <${Stat} icon="send" label="Sent this month" value=${num(sent)} sub=${allowance ? `of ${num(allowance)} allowed` : 'No monthly cap'}
            tone=${limits.sending_stopped ? 'danger' : limits.over_quota ? 'warn' : 'mem'} href=${here('usage')} active=${current === 'usage'} />
          <${Stat} icon="key" label="Credentials" value=${ofQuota(seats(t), t.quota_mailboxes)} sub=${seatsFull ? 'Plan is full' : 'Senders on this service'}
            tone=${seatsFull ? 'warn' : 'cpu'} href=${here('credentials')} active=${current === 'credentials'} />
        ` : html`
          <${Stat} icon="inbox" label="Mailboxes" value=${ofQuota(seats(t), t.quota_mailboxes)} sub=${seatsFull ? 'Plan is full' : `${num(c.alias || 0)} alias${Number(c.alias) === 1 ? '' : 'es'} \u00b7 ${num(c.group || 0)} group${Number(c.group) === 1 ? '' : 's'}`}
            tone=${seatsFull ? 'warn' : 'mem'} href=${here('mailboxes')} active=${current === 'mailboxes'} />
          <${Stat} icon="database" label="Storage" value=${bytes(t.used_bytes || 0)} sub=${Number(t.quota_storage_bytes) > 0 ? `of ${bytes(t.quota_storage_bytes)}` : 'No limit set'}
            tone=${storagePct >= 90 ? 'danger' : storagePct >= 75 ? 'warn' : 'disk'} href=${here('usage')} active=${current === 'usage'} />
        `}
        <${Stat} icon="globe" label="Domains" value=${ofQuota(c.domains, t.quota_domains)} sub=${pendingDomains ? `${pendingDomains} waiting on DNS` : domainRows.length ? 'All verified' : 'None yet'}
          tone=${pendingDomains ? 'warn' : 'cpu'} href=${here('domains')} active=${current === 'domains'} />
        <${Stat} icon="activity" label="Bounce rate" value=${`${Number(t.bounce_rate_pct || 0)}%`} sub=${`${Number(t.complaint_rate_pct || 0)}% complaints`}
          tone=${t.sending_frozen ? 'danger' : t.review_flag ? 'warn' : 'net'} href=${here('events')} active=${current === 'events'} />
      <//>

      <${Panel} icon="info" title="Service" subtitle="What the customer bought and where it runs">
        <${Facts} cols=${3} items=${[
          { label: 'Order', value: t.org_service_id ? html`<${Link} href=${`/staff/orders/${t.org_service_id}`}>#${t.org_service_id}${t.service?.hostname ? ` \u00b7 ${t.service.hostname}` : ''}<//>` : null },
          { label: 'Plan', value: `${planWords(t)} \u00b7 ${planExtras(t)}` },
          { label: 'Tier', value: humanize(t.tier || 'probation'), help: 'New services start on probation and move up as their sending record grows; the tier sets how fast the hourly ceiling rises.' },
          { label: 'Mail category', value: humanize(t.default_category || 'transactional'), help: 'Transactional mail is one-to-one and expected; marketing mail is bulk and held to stricter bounce and complaint rates.' },
          { label: 'SMTP host', value: smtp, mono: true, copy: Boolean(smtp) },
          !isRelay && { label: 'IMAP host', value: imap, mono: true, copy: Boolean(imap) },
          { label: 'Cluster', value: t.cluster ? `${t.cluster.name}${t.cluster.region ? ` \u00b7 ${t.cluster.region}` : ''}` : null },
          { label: 'Reputation checked', value: t.reputation_checked_at ? html`<span title=${when(t.reputation_checked_at)}>${ago(t.reputation_checked_at)}</span>` : 'Not yet' },
        ]} />
      <//>

      <${Tabs} ariaLabel="Email service" tabs=${tabs.map((x) => ({ ...x, count: x.key === 'domains' ? Number(c.domains || 0) : x.key === 'mailboxes' || x.key === 'credentials' ? seats(t) : undefined }))} value=${current} onChange=${setTab} />

      ${current === 'domains' && html`<${DomainsTab} id=${id} tenant=${t} refreshKey=${domainsKey} onAdd=${domainsFull ? undefined : () => setAdding(true)} reload=${summary.reload} />`}
      ${current === 'mailboxes' && html`<${MailboxesTab} id=${id} tenant=${t} reload=${summary.reload} />`}
      ${current === 'credentials' && html`<${CredentialsTab} id=${id} tenant=${t} reload=${summary.reload} />`}
      ${current === 'events' && html`<${EventsTab} id=${id} />`}
      ${current === 'usage' && html`<${UsageTab} id=${id} tenant=${t} />`}
    <//>
  `;
}
