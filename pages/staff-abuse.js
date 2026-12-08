/**
 * Abuse: the waves of sign-ups the brand's accounts share something in,
 * the rules that keep them out, and the bulk runs that act on them.
 *
 * Four tiles lead the page, quiet while there is nothing behind them: the
 * patterns to review (the Desk's panel of the same name), the ones blocked,
 * the rules and the runs still working. Under them, three tabs on `?tab=`.
 * Patterns lists what many new accounts shared
 * within an hour (an email domain, a network, a server name); each row
 * leads to the accounts behind it and, for an admin, blocks or
 * dismisses it. Below admin those items stay in the menu, dimmed. Rules lists the brand's own blocks and allows beside the
 * platform's, which read only. Bulk runs is the history of runs started from
 * Customers and Servers, each opening its progress. Tier 3 support and up
 * read everything; writes are an admin's, as the API decides. Below Tier 3 an
 * address that reaches the page shows who may read it and asks the API nothing.
 * `docs/architecture/FREE_TIER_ABUSE_RULES.md` is the contract.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Select } from '../components/select.js';
import { showToast } from '../components/toast.js';
import { can, needsRole, useInvoiceReader } from '../lib/staff-view.js';
import {
  BulkRunModal,
  Button,
  Callout,
  DataTable,
  Field,
  LoadError,
  Meter,
  Panel,
  PickField,
  ReasonField,
  RowSub,
  RowTitle,
  Segmented,
  StaffModal,
  StaffPage,
  Stat,
  StatStrip,
  StatusPill,
  Tabs,
  TextArea,
  TextInput,
  Toolbar,
  ago,
  bulkRunLive,
  bulkRunTitle,
  countText,
  dateOnly,
  describe,
  describeRunFilter,
  num,
  ruleEnded,
  useLoad,
  useStaffConfirm,
  useTab,
  useUrlFilters,
  when,
} from '../components/staff-ui.js';
import { LIMITS } from '../lib/input-limits.js';

const html = htm.bind(h);

const PAGE = 50;

const TABS = [
  { key: 'patterns', label: 'Patterns', icon: 'shield-alert' },
  { key: 'rules', label: 'Rules', icon: 'shield-check' },
  { key: 'runs', label: 'Bulk runs', icon: 'layers' },
];

/** What a pattern's accounts share, in words. */
export const PATTERN_KINDS = {
  email_domain: 'Email domain',
  signup_network: 'Sign-up network',
  order_network: 'Free-order network',
  server_name: 'Server name',
};

const patternName = (p) => p?.value || `Pattern #${p?.id}`;

/** What a rule matches, in words. */
export const RULE_KINDS = {
  email_domain: 'Email domain',
  ip_cidr: 'Network',
  server_name: 'Server name',
};

const RULE_ACTIONS = {
  block: 'Block',
  allow: 'Allow',
  nonresidential: 'Count as VPN or hosting',
};

const RULE_SOURCES = {
  staff: 'Added by staff',
  admin: 'Added by Coritan',
  pattern: 'From a pattern',
};

/** What blocking each kind of pattern refuses: the sentence the confirm opens with. */
const BLOCK_EFFECT = {
  email_domain: 'New sign-ups and free orders from this domain are refused.',
  signup_network: 'Free orders from this network are refused.',
  order_network: 'Free orders from this network are refused.',
  server_name: 'Free servers with this name, whatever number follows it, are refused.',
};

const STATUSES = [
  { value: 'open', label: 'Open' },
  { value: 'blocked', label: 'Blocked' },
  { value: 'dismissed', label: 'Dismissed' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'all', label: 'All' },
];

const STATUS_EMPTY = {
  open: 'No value is shared by enough new accounts right now.',
  blocked: 'No pattern is blocked.',
  dismissed: 'No pattern is dismissed.',
  resolved: 'No pattern has gone quiet yet.',
  all: 'We raise a pattern when many new accounts share an email domain, a network or a server name within an hour.',
};

/** The rule a pattern carries, as its status line: "blocked until 28 Sep 14:05", "blocked with no end", "block ended 21 Sep 14:05". */
function ruleNote(p) {
  if (p.status === 'dismissed' && p.dismissed_until) return `until ${dateOnly(p.dismissed_until)}`;
  const rule = p.rule;
  if (!rule) return '';
  if (ruleEnded(rule)) return `${rule.action === 'allow' ? 'allow' : 'block'} ended ${when(rule.expires_at)}`;
  const action = rule.action === 'allow' ? 'allowed' : 'blocked';
  return rule.expires_at ? `${action} until ${when(rule.expires_at)}` : `${action} with no end`;
}

/** Whether a pattern's block is still in force: blocked, and its rule has not ended. */
const blockInForce = (p) => p.status === 'blocked' && !ruleEnded(p.rule);

/** Tells the page a tab's list has arrived, so its header can say when. */
function useArrived(data, onLoaded) {
  useEffect(() => { if (data != null) onLoaded?.(); }, [data]);
}

// --- patterns ---------------------------------------------------------------------

function Patterns({ me, tick, onLoaded }) {
  const { filters, update, reset, isFiltered } = useUrlFilters({ status: 'open', kind: '', offset: 0 });
  const { status, kind, offset } = filters;
  const [busy, setBusy] = useState('');
  const { confirm, modal } = useStaffConfirm();
  const list = useLoad(() => {
    const params = new URLSearchParams({ status, limit: String(PAGE), offset: String(offset) });
    if (kind) params.set('kind', kind);
    return staffApi.get(`staff/abuse/patterns?${params}`);
  }, [status, kind, offset, tick]);
  useArrived(list.data, onLoaded);
  const rows = list.data?.patterns || [];
  const counts = list.data?.counts || {};
  const gate = (spec) => (can(me, 'admin') ? spec : { ...spec, disabled: true, hint: needsRole('admin'), onClick: undefined });
  const kindOptions = [{ value: '', label: 'Any kind' }, ...Object.entries(PATTERN_KINDS).map(([value, label]) => ({ value, label }))];

  const block = async (p, hours) => {
    const reason = { value: '' };
    const lasting = hours ? `for ${hours} hours` : 'with no end';
    const ok = await confirm({
      title: `Block ${patternName(p)} ${lasting}?`,
      body: html`
        <div class="mcsh-stack">
          <p>${BLOCK_EFFECT[p.kind] || 'The value is refused.'} ${hours ? `The block lifts on its own after ${hours} hours.` : 'The block stays until someone removes its rule.'} Accounts that already exist keep working until you act on them.</p>
          <${ReasonField} holder=${reason} placeholder="Bot sign-ups on one throwaway domain" hint="Optional. Kept on the rule for the next person." />
        </div>
      `,
      confirmLabel: `Block ${lasting}`,
      danger: true,
      icon: 'ban',
    });
    if (!ok) return;
    setBusy(`block-${p.id}`);
    try {
      await staffApi.post(`staff/abuse/patterns/${p.id}/block`, { hours: hours || null, reason: reason.value.trim() || null });
      showToast(`${patternName(p)} blocked ${lasting}`);
      list.reload();
    } catch (err) {
      showToast(`Could not block ${patternName(p)} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const dismiss = async (p) => {
    const ok = await confirm({
      title: `Dismiss ${patternName(p)} for 7 days?`,
      body: html`<p>The pattern does not open again for 7 days, however many accounts share the value. ${p.rule ? 'The rule it already has stays in place.' : ''}</p>`,
      confirmLabel: 'Dismiss for 7 days',
      icon: 'x-circle',
    });
    if (!ok) return;
    setBusy(`dismiss-${p.id}`);
    try {
      await staffApi.post(`staff/abuse/patterns/${p.id}/dismiss`, { days: 7 });
      showToast(`${patternName(p)} dismissed for 7 days`);
      list.reload();
    } catch (err) {
      showToast(`Could not dismiss ${patternName(p)} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const chips = [
    kind && { key: 'kind', label: `Kind: ${PATTERN_KINDS[kind] || kind}`, onRemove: () => update({ kind: '' }) },
  ];

  return html`
    <${Panel} icon="shield-alert" title=${status === 'open' ? 'Patterns to review' : 'Patterns'} flush=${true}
      subtitle="Values many new accounts shared within an hour"
      help="Every 5 minutes we count the accounts that signed up, and the free servers ordered, in the last hour. A value opens a pattern when enough different accounts share it. An email domain that no account older than 30 days uses is blocked for 24 hours at once. A pattern with nothing new for 24 hours reads resolved.">
      <${Toolbar}
        active=${chips}
        onReset=${isFiltered ? reset : undefined}
        count=${list.loading && !list.data ? undefined : list.data?.total}
        countLabel=${list.data?.total === 1 ? 'pattern' : 'patterns'}
      >
        <${Segmented} ariaLabel="Pattern status" value=${status} onChange=${(v) => update({ status: v })}
          options=${STATUSES.map((s) => ({ ...s, count: counts[s.value] ?? (s.value === 'all' && list.data ? Object.values(counts).reduce((n, c) => n + Number(c || 0), 0) : undefined) }))} />
        <div class="mcsh-staff-toolbar__picks">
          <${Select} value=${kind} options=${kindOptions} onChange=${(v) => update({ kind: v })} aria-label="Kind" class="mcsh-staff-pick" />
        </div>
      <//>
      ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
      <${DataTable}
        loading=${list.loading}
        rows=${rows}
        emptyIcon=${status === 'open' && !kind ? 'check-circle' : 'shield-check'}
        emptyTitle=${status === 'open' && !kind ? 'No patterns to review' : kind || status !== 'all' ? 'No patterns match these filters' : 'No patterns yet'}
        emptyBody=${STATUS_EMPTY[status] || STATUS_EMPTY.all}
        emptyAction=${isFiltered && html`<${Button} size="sm" variant="outline" onClick=${reset}>Clear filters<//>`}
        rowHref=${(p) => `/staff/customers?pattern_id=${p.id}`}
        menuLabel=${(p) => `Actions for ${patternName(p)}`}
        rowMenu=${(p) => [
          { label: 'View accounts', icon: 'users', href: `/staff/customers?pattern_id=${p.id}`, hint: 'Every account that matches' },
          { label: 'View servers', icon: 'server', href: `/staff/servers?status=all&pattern_id=${p.id}`, hint: 'Their servers, in every status' },
          { separator: true },
          !blockInForce(p) && gate({ label: 'Block for 24 hours…', icon: 'clock', danger: true, disabled: Boolean(busy), onClick: () => block(p, 24) }),
          !(blockInForce(p) && p.rule && !p.rule.expires_at) && gate({ label: 'Block with no end…', icon: 'ban', danger: true, disabled: Boolean(busy), onClick: () => block(p, null) }),
          p.status !== 'dismissed' && gate({ label: 'Dismiss for 7 days…', icon: 'x-circle', disabled: Boolean(busy), onClick: () => dismiss(p) }),
        ]}
        pagination=${{ offset, limit: PAGE, total: list.data?.total, count: rows.length, onPageChange: (next) => update({ offset: next }) }}
        columns=${[
          { key: 'value', label: 'Shared value', fill: true, render: (p) => html`
            <div class="mcsh-staff-cell">
              <${RowTitle} href=${`/staff/customers?pattern_id=${p.id}`}>${patternName(p)}<//>
              <${RowSub} title=${(p.sample || []).map((s) => s.email).join(', ') || undefined}>${[PATTERN_KINDS[p.kind] || p.kind, p.sample?.[0]?.email ? `such as ${p.sample[0].email}` : ''].filter(Boolean).join(' · ')}<//>
            </div>` },
          { key: 'status', label: 'Status', shrink: true, render: (p) => html`
            <div class="mcsh-staff-cell">
              <${StatusPill} status=${p.status} />
              ${ruleNote(p) && html`<span class="mcsh-quiet mcsh-xs">${ruleNote(p)}</span>`}
            </div>` },
          { key: 'window_count', label: 'Last hour', align: 'num', shrink: true, title: 'Accounts in the last hour that share the value', render: (p) => num(p.window_count || 0) },
          { key: 'total_count', label: 'In all', align: 'num', shrink: true, title: 'Every account that has shared the value since the pattern opened', render: (p) => num(p.total_count || 0) },
          { key: 'first_seen_at', label: 'First seen', align: 'right', shrink: true, hideBelow: 'md', render: (p) => html`<span title=${when(p.first_seen_at)}>${dateOnly(p.first_seen_at)}</span>` },
          { key: 'last_seen_at', label: 'Last seen', align: 'right', shrink: true, render: (p) => html`<span title=${when(p.last_seen_at)}>${ago(p.last_seen_at)}</span>` },
        ]}
      />
      ${modal}
    <//>
  `;
}

// --- rules ------------------------------------------------------------------------

const RULE_HOURS = [
  { value: '', label: 'No end' },
  { value: '24', label: '24 hours' },
  { value: '168', label: '7 days' },
  { value: '720', label: '30 days' },
];

const VALUE_HINT = {
  email_domain: 'Everything after the @. Subdomains are covered too.',
  ip_cidr: 'An address or a network, such as 203.0.113.0/24. At most a /8 for IPv4 or a /16 for IPv6.',
  server_name: 'The name without its trailing number; survival covers survival1 and survival22.',
};

const VALUE_PLACEHOLDER = {
  email_domain: 'whateverbro.com',
  ip_cidr: '203.0.113.0/24',
  server_name: 'freeminer',
};

function AddRuleModal({ onClose, onDone }) {
  const [kind, setKind] = useState('email_domain');
  const [value, setValue] = useState('');
  const [action, setAction] = useState('block');
  const [hours, setHours] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const actions = Object.entries(RULE_ACTIONS)
    .filter(([key]) => key !== 'nonresidential' || kind === 'ip_cidr')
    .map(([key, label]) => ({ value: key, label }));
  const ready = value.trim().length > 0;
  const pickKind = (next) => {
    setKind(next);
    if (next !== 'ip_cidr' && action === 'nonresidential') setAction('block');
    setError('');
  };
  const submit = async (e) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      const rule = await staffApi.post('staff/abuse/rules', {
        kind,
        value: value.trim(),
        action,
        reason: reason.trim() || null,
        hours: hours ? Number(hours) : null,
      });
      showToast(`${RULE_ACTIONS[rule?.action || action]} rule added for ${rule?.value || value.trim()}`);
      onDone?.();
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  };
  return html`
    <${StaffModal} title="Add a rule" subtitle="Blocks or allows one value on this brand" icon="shield-check" onClose=${onClose} busy=${busy}
      footer=${html`
        <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-abuse-rule" variant=${action === 'block' ? 'danger' : 'accent'} icon="plus" loading=${busy} disabled=${!ready}>Add rule<//>
      `}>
      <form id="staff-abuse-rule" class="mcsh-stack" onSubmit=${submit}>
        ${error && html`<${Callout} tone="danger" title="The rule was not added" compact>${error}<//>`}
        <${PickField} id="ar-kind" label="Kind" value=${kind} disabled=${busy} onChange=${pickKind}
          options=${Object.entries(RULE_KINDS).map(([key, label]) => ({ value: key, label }))} />
        <${Field} label="Value" id="ar-value" required hint=${VALUE_HINT[kind]}>
          <${TextInput} value=${value} maxlength=${LIMITS.DOMAIN} onChange=${setValue} placeholder=${VALUE_PLACEHOLDER[kind]} mono=${kind !== 'server_name'} disabled=${busy} autofocus autocomplete="off" spellcheck="false" />
        <//>
        <div class="mcsh-staff-grid mcsh-staff-grid--pair">
          <${PickField} id="ar-action" label="Action" value=${action} disabled=${busy} options=${actions} onChange=${setAction} />
          <${PickField} id="ar-hours" label="Lasts" value=${hours} disabled=${busy} options=${RULE_HOURS} onChange=${setHours} />
        </div>
        <p class="mcsh-sm mcsh-muted">${action === 'allow'
          ? 'An allowed value is left out of patterns and out of automatic blocks.'
          : action === 'nonresidential'
            ? 'Addresses in this network count as VPN or hosting when a free order is checked, so a free server needs a qualifying Discord link.'
            : kind === 'email_domain' ? 'New sign-ups and free orders from this domain are refused.' : kind === 'ip_cidr' ? 'Free orders from this network are refused.' : 'Free servers with this name are refused.'}</p>
        <${Field} label="Reason" id="ar-reason" optional hint="Kept on the rule for the next person">
          <${TextArea} rows=${2} maxlength="500" value=${reason} onChange=${setReason} placeholder="Bot wave on 27 September" disabled=${busy} />
        <//>
      </form>
    <//>
  `;
}

function Rules({ me, tick, onLoaded }) {
  const { filters, update, reset, isFiltered } = useUrlFilters({ rule_kind: '', offset: 0 });
  const { rule_kind: kind, offset } = filters;
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState('');
  const { confirm, modal } = useStaffConfirm();
  const list = useLoad(() => {
    const params = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
    if (kind) params.set('kind', kind);
    return staffApi.get(`staff/abuse/rules?${params}`);
  }, [kind, offset, tick]);
  useArrived(list.data, onLoaded);
  const rows = list.data?.rules || [];
  const admin = can(me, 'admin');
  const kindOptions = [{ value: '', label: 'Any kind' }, ...Object.entries(RULE_KINDS).map(([value, label]) => ({ value, label }))];

  const remove = async (r) => {
    const ok = await confirm({
      title: `Remove the rule for ${r.value}?`,
      body: html`<p>${r.action === 'allow' ? `${r.value} can raise patterns and be blocked automatically again.` : `${r.value} is let in again.`} ${r.pattern_id ? 'The pattern it blocked goes back to open.' : ''}</p>`,
      confirmLabel: 'Remove rule',
      danger: true,
      icon: 'trash',
    });
    if (!ok) return;
    setBusy(`rule-${r.id}`);
    try {
      await staffApi.delete(`staff/abuse/rules/${r.id}`);
      showToast(`Rule for ${r.value} removed`);
      list.reload();
    } catch (err) {
      showToast(`Could not remove the rule for ${r.value} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const chips = [kind && { key: 'kind', label: `Kind: ${RULE_KINDS[kind] || kind}`, onRemove: () => update({ rule_kind: '' }) }];

  return html`
    <${Panel} icon="shield-check" title="Rules" flush=${true}
      subtitle="The brand's blocks and allows, and Coritan's for every brand"
      help="A rule blocks or allows one email domain, network or server name. The brand's own rule for a value decides before Coritan's. Coritan's rules apply to every storefront; you can read them but not remove them. An expired rule stays listed and no longer applies."
      action=${me && html`<${Button} size="sm" variant="accent" icon="plus" disabledReason=${admin ? undefined : needsRole('admin')} onClick=${() => setAdding(true)}>Add rule…<//>`}>
      <${Toolbar}
        active=${chips}
        onReset=${isFiltered ? reset : undefined}
        count=${list.loading && !list.data ? undefined : list.data?.total}
        countLabel=${list.data?.total === 1 ? 'rule' : 'rules'}
      >
        <div class="mcsh-staff-toolbar__picks">
          <${Select} value=${kind} options=${kindOptions} onChange=${(v) => update({ rule_kind: v })} aria-label="Kind" class="mcsh-staff-pick" />
        </div>
      <//>
      ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
      <${DataTable}
        loading=${list.loading}
        rows=${rows}
        emptyIcon="shield-check"
        emptyTitle=${isFiltered ? 'No rules match these filters' : 'No rules yet'}
        emptyBody=${isFiltered ? 'Clear a filter to widen the view.' : 'Blocking a pattern writes a rule. An admin can also add one here.'}
        emptyAction=${isFiltered ? html`<${Button} size="sm" variant="outline" onClick=${reset}>Clear filters<//>` : me && html`<${Button} size="sm" variant="outline" icon="plus" disabledReason=${admin ? undefined : needsRole('admin')} onClick=${() => setAdding(true)}>Add rule…<//>`}
        menuLabel=${(r) => `Actions for the rule on ${r.value}`}
        rowMenu=${(r) => [
          r.pattern_id && { label: 'View accounts', icon: 'users', href: `/staff/customers?pattern_id=${r.pattern_id}`, hint: 'The pattern it came from' },
          r.scope === 'org' && r.pattern_id && { separator: true },
          r.scope === 'org' && (admin
            ? { label: 'Remove…', icon: 'trash', danger: true, disabled: Boolean(busy), onClick: () => remove(r) }
            : { label: 'Remove…', icon: 'trash', danger: true, disabled: true, hint: needsRole('admin') }),
        ]}
        pagination=${{ offset, limit: PAGE, total: list.data?.total, count: rows.length, onPageChange: (next) => update({ offset: next }) }}
        columns=${[
          { key: 'value', label: 'Value', fill: true, render: (r) => html`
            <div class="mcsh-staff-cell">
              <${RowTitle}><span class=${r.kind === 'server_name' ? '' : 'mcsh-mono'}>${r.value}</span><//>
              <${RowSub} title=${r.reason || undefined}>${[RULE_KINDS[r.kind] || r.kind, r.reason].filter(Boolean).join(' · ')}<//>
            </div>` },
          { key: 'action', label: 'Action', shrink: true, render: (r) => html`<${StatusPill} status=${r.action} label=${RULE_ACTIONS[r.action] || r.action} />` },
          { key: 'scope', label: 'Set by', shrink: true, render: (r) => html`
            <div class="mcsh-staff-cell">
              <span>${r.scope === 'platform' ? 'Coritan' : 'This brand'}</span>
              <span class="mcsh-quiet mcsh-xs">${RULE_SOURCES[r.source] || r.source || ''}</span>
            </div>` },
          { key: 'expires_at', label: 'Ends', align: 'right', shrink: true, render: (r) => {
            if (!r.expires_at) return html`<span class="mcsh-quiet">No end</span>`;
            const past = ruleEnded(r);
            return html`<span class=${past ? 'mcsh-quiet' : ''} title=${when(r.expires_at)}>${past ? 'Ended ' : ''}${dateOnly(r.expires_at)}</span>`;
          } },
          { key: 'created_at', label: 'Added', align: 'right', shrink: true, hideBelow: 'md', render: (r) => html`<span title=${when(r.created_at)}>${ago(r.created_at)}</span>` },
        ]}
      />
      ${adding && html`<${AddRuleModal} onClose=${() => setAdding(false)} onDone=${() => { setAdding(false); list.reload(); }} />`}
      ${modal}
    <//>
  `;
}

// --- bulk runs --------------------------------------------------------------------

function Runs({ me, tick, onLoaded }) {
  const { filters, update } = useUrlFilters({ offset: 0 });
  const { offset } = filters;
  const [open, setOpen] = useState(null);
  const list = useLoad(() => staffApi.get(`staff/abuse/bulk-runs?limit=${PAGE}&offset=${offset}`), [offset, tick]);
  useArrived(list.data, onLoaded);
  const rows = list.data?.runs || [];
  return html`
    <${Panel} icon="layers" title="Bulk runs" flush=${true}
      subtitle="One action over every account or server a filter matched, newest first"
      help="Start a run from Customers or Servers: filter the list, tick the page, then select every match. A run works through its selection in the background, 100 at a time, and opens tickets or emails customers only when asked to. Cancel stops it before the next 100; what it already did stays done.">
      ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
      <${DataTable}
        loading=${list.loading}
        rows=${rows}
        rowKey=${(r) => r.uuid}
        stack=${true}
        emptyIcon="layers"
        emptyTitle="No bulk runs yet"
        emptyBody="Filter Customers or Servers, tick the page and select every match to start one."
        onRow=${(r) => setOpen(r)}
        keyboard=${true}
        pagination=${{ offset, limit: PAGE, total: list.data?.total, count: rows.length, onPageChange: (next) => update({ offset: next }) }}
        columns=${[
          { key: 'run', label: 'Run', fill: true, render: (r) => html`
            <div class="mcsh-staff-cell">
              <${RowTitle}>${bulkRunTitle(r)}<//>
              <${RowSub} title=${r.reason || undefined}>${[describeRunFilter(r.filter, { pattern: r.pattern }), r.reason].filter(Boolean).join(' · ')}<//>
            </div>` },
          { key: 'status', label: 'Status', shrink: true, render: (r) => html`<${StatusPill} status=${r.status} />` },
          { key: 'progress', label: 'Progress', shrink: true, render: (r) => html`
            <div class="mcsh-staff-cell">
              <span class="mcsh-sm">${countText(Number(r.processed) || 0)} of ${countText(Number(r.total) || 0)}</span>
              <${Meter} value=${Math.min(Number(r.processed) || 0, Number(r.total) || 0)} max=${Number(r.total) || 1} tone=${r.status === 'failed' ? 'danger' : r.status === 'cancelled' ? 'warn' : 'accent'} label=${`${bulkRunTitle(r)} processed`} />
            </div>` },
          { key: 'applied', label: 'Applied', align: 'num', shrink: true, hideBelow: 'md', render: (r) => html`${countText(Number(r.applied) || 0)}${Number(r.skipped) ? html`<span class="mcsh-quiet mcsh-xs" title="Skipped"> · ${countText(Number(r.skipped))} skipped</span>` : ''}` },
          { key: 'created_at', label: 'Started', align: 'right', shrink: true, render: (r) => html`<span title=${when(r.created_at)}>${ago(r.created_at)}</span>` },
        ]}
      />
      ${open && html`<${BulkRunModal} uuid=${open.uuid} run=${open} canCancel=${can(me, 'support')}
        onClose=${() => { setOpen(null); list.reload(); }} />`}
    <//>
  `;
}

// --- the page ---------------------------------------------------------------------

/** Below Tier 3 the API refuses every read here, so the page says so and asks it nothing. */
const ABUSE_ROLES_NOTE = 'Patterns, rules and bulk runs open for Tier 3 support, billing, admin and owner. Ask an admin if you need them.';

function AbuseConsole({ me }) {
  const [tab, setTab] = useTab(TABS, 'patterns');
  // The header's refresh; the open tab reloads when it moves.
  const [tick, setTick] = useState(0);
  const [updatedAt, setUpdatedAt] = useState(null);
  const arrived = useCallback(() => setUpdatedAt(new Date()), []);
  useEffect(() => { setUpdatedAt(null); }, [tab]);
  const summary = useLoad(() => staffApi.get('staff/abuse/patterns?status=open&limit=1').catch(() => null), [tick]);
  const runs = useLoad(() => staffApi.get('staff/abuse/bulk-runs?limit=20').catch(() => null), [tick]);
  const rules = useLoad(() => staffApi.get('staff/abuse/rules?limit=1').catch(() => null), [tick]);
  const counts = summary.data?.counts || {};
  const openCount = Number(counts.open) || 0;
  const liveRuns = (runs.data?.runs || []).filter(bulkRunLive).length;
  const tabs = TABS.map((t) => ({
    ...t,
    count: t.key === 'patterns' && openCount ? openCount : t.key === 'runs' && liveRuns ? liveRuns : undefined,
    title: t.key === 'patterns' ? 'Open patterns' : t.key === 'runs' ? 'Runs still working' : undefined,
  }));
  const known = (load) => load.data != null;
  return html`
    <${StaffPage} icon="shield-alert" title="Abuse" subtitle="Waves of sign-ups, the rules that stop them, and the runs that act on them"
      onRefresh=${() => setTick((n) => n + 1)} refreshing=${summary.loading && known(summary)} updatedAt=${updatedAt}>
      <${StatStrip} cols=${4}>
        <${Stat} icon="shield-alert" tone="warn" label="Patterns to review" value=${known(summary) ? openCount : undefined} loading=${summary.loading && !known(summary)}
          quiet=${known(summary) && !openCount} sub=${openCount ? 'Waiting for a decision' : 'Nothing to review'} href="/staff/abuse" />
        <${Stat} icon="ban" tone="danger" label="Blocked" value=${known(summary) ? Number(counts.blocked) || 0 : undefined} loading=${summary.loading && !known(summary)}
          quiet=${known(summary) && !Number(counts.blocked)} sub="Kept out by a rule" href="/staff/abuse?status=blocked" />
        <${Stat} icon="shield-check" tone="info" label="Rules" value=${known(rules) ? Number(rules.data.total) || 0 : undefined} loading=${rules.loading && !known(rules)}
          quiet=${known(rules) && !Number(rules.data.total)} sub="Brand and Coritan" href="/staff/abuse?tab=rules" />
        <${Stat} icon="layers" tone="accent" label="Runs working" value=${known(runs) ? liveRuns : undefined} loading=${runs.loading && !known(runs)}
          quiet=${known(runs) && !liveRuns} sub=${liveRuns ? 'Working now' : 'No run in progress'} href="/staff/abuse?tab=runs" />
      <//>
      <${Tabs} tabs=${tabs} value=${tab} onChange=${setTab} ariaLabel="Abuse" />
      ${tab === 'patterns' ? html`<${Patterns} me=${me} tick=${tick} onLoaded=${arrived} />` : tab === 'rules' ? html`<${Rules} me=${me} tick=${tick} onLoaded=${arrived} />` : html`<${Runs} me=${me} tick=${tick} onLoaded=${arrived} />`}
    <//>
  `;
}

export function StaffAbusePage() {
  // Tier 3 and up read this page, the same line the invoices follow: nothing is asked of the API until the member is known.
  const { me, reads, waiting } = useInvoiceReader();
  if (waiting || !reads) {
    return html`
      <${StaffPage} icon="shield-alert" title="Abuse" subtitle="Waves of sign-ups, the rules that stop them, and the runs that act on them">
        ${!waiting && html`<${Callout} tone="info" icon="lock" compact>${ABUSE_ROLES_NOTE}<//>`}
      <//>
    `;
  }
  return html`<${AbuseConsole} me=${me} />`;
}
