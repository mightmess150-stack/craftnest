/**
 * Alerts: what the platform has told the member, and what it watches for.
 *
 * Two tabs. Notifications is the bell's list: the alerts that fired, unread
 * first, each linking to the page that shows the thing. Rules is what makes
 * them fire: one row per alert rule (what it watches in words, where it goes,
 * when it was last checked and fired) and a card per kind of alert to add.
 * Reading is for everyone who can open the console; changing a rule needs
 * billing or higher, and below that every control says so.
 *
 * The bell in the shell counts the same unread alerts. After the page changes
 * the count it raises `mcsh-staff-alerts-changed` on `window` with
 * `detail.unread`, so the bell follows without a reload.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from '../components/toast.js';
import { can, fetchMe, needsRole, useMe, useUrlFilters } from '../lib/staff-view.js';
import {
  CHANNELS,
  COOLDOWN_MAX,
  COOLDOWN_MIN,
  NAME_MAX,
  RECIPIENTS_MAX,
  SEVERITY,
  announceUnread,
  checkedLine,
  checkedTitle,
  emptyForm,
  formErrors,
  formFromRule,
  kindOf,
  levelOfRole,
  phraseFor,
  ruleBody,
  testSummary,
} from '../lib/staff-alerts.js';
import {
  Button,
  Callout,
  EmptyState,
  Field,
  IconButton,
  Link,
  LoadError,
  Menu,
  Pagination,
  Panel,
  Segmented,
  StaffGate,
  StaffModal,
  StaffPage,
  StaffSection,
  StaffWait,
  StatusPill,
  Tabs,
  TextArea,
  TextInput,
  Toggle,
  Toolbar,
  ago,
  cx,
  describe,
  humanize,
  num,
  useLoad,
  useStaffConfirm,
  useTab,
  when,
} from '../components/staff-ui.js';

const html = htm.bind(h);

const PAGE = 25;
const MANAGE = 'billing';
const MANAGE_REASON = needsRole(MANAGE);

/** "Could not pause Tickets past target · Alert not found.": the error toast, with the API's reason. */
const fail = (what, err) => showToast(`Could not ${what} · ${describe(err)}`, 'error');

const asList = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);

// --- Notifications ---------------------------------------------------------------------------

/** A notification's link: inside the console it navigates in place, anywhere else it opens as a plain link. */
function AlertLink({ href, children }) {
  if (typeof href === 'string' && href.startsWith('/') && !href.startsWith('//')) return html`<${Link} href=${href} class="mcsh-staff-alerts__link">${children}<//>`;
  return html`<span class="mcsh-staff-alerts__link">${children}</span>`;
}

function NotificationItem({ item, onRead, busy }) {
  const sev = SEVERITY[item.severity] || SEVERITY.info;
  const unread = !item.read;
  return html`
    <li class=${cx('mcsh-staff-alerts__item', unread && 'is-unread')}>
      <span class="mcsh-staff-alerts__sev"><${StatusPill} status=${sev.status} label=${sev.label} size="sm" /></span>
      <div class="mcsh-staff-alerts__main">
        <p class="mcsh-staff-alerts__title">
          ${unread && html`<span class="mcsh-staff-alerts__dot" role="img" aria-label="Unread"></span>`}
          <${AlertLink} href=${item.href}>${item.title || 'Alert'}<//>
        </p>
        ${item.body && html`<p class="mcsh-staff-alerts__body">${item.body}</p>`}
        <p class="mcsh-staff-alerts__meta">
          <span title=${when(item.created_at)}>${ago(item.created_at)}</span>
          <span aria-hidden="true">·</span>
          <span>${item.rule_name || 'A rule that was deleted'}</span>
        </p>
      </div>
      ${unread && html`
        <div class="mcsh-staff-alerts__side">
          <${Button} size="sm" icon="check" loading=${busy} onClick=${() => onRead(item)}>Mark read<//>
        </div>
      `}
    </li>
  `;
}

function NotificationsTab({ canManage, onRules, filters, update, list, onChanged }) {
  const [busy, setBusy] = useState('');
  const data = list.data;
  const items = asList(data?.items);
  const unread = Number(data?.unread) || 0;
  const onlyUnread = filters.show === 'unread';
  const offset = Number(filters.offset) || 0;

  const markRead = async (item) => {
    setBusy(String(item.id));
    try {
      const out = await staffApi.post('staff/notifications/read', { ids: [item.id] });
      announceUnread(out?.unread);
      showToast(`${item.title || 'Alert'} marked read`);
      onChanged();
    } catch (err) {
      fail(`mark ${item.title || 'the alert'} read`, err);
    } finally {
      setBusy('');
    }
  };

  const markAll = async () => {
    setBusy('all');
    try {
      const out = await staffApi.post('staff/notifications/read', { all: true });
      announceUnread(out?.unread ?? 0);
      showToast(out?.marked ? `${num(out.marked)} alert${out.marked === 1 ? '' : 's'} marked read` : 'Every alert is already read');
      onChanged();
    } catch (err) {
      fail('mark every alert read', err);
    } finally {
      setBusy('');
    }
  };

  const empty = onlyUnread
    ? html`<${EmptyState} icon="check-circle" title="No unread alerts" body="Every alert you can read is marked read."
        action=${html`<${Button} size="sm" onClick=${() => update({ show: 'all' })}>Show every alert<//>`} />`
    : html`<${EmptyState} icon="bell" title="No alerts yet" body="Alerts appear here when a rule fires."
        action=${canManage ? html`<${Button} size="sm" icon="sliders" onClick=${onRules}>See the rules<//>` : undefined} />`;

  return html`
    <${Toolbar}
      count=${data ? data.total : undefined}
      countLabel=${Number(data?.total) === 1 ? 'alert' : 'alerts'}
      right=${html`<${Button} size="sm" icon="check-check" disabled=${!unread || busy === 'all'} loading=${busy === 'all'} onClick=${markAll}>Mark all read<//>`}
    >
      <${Segmented}
        ariaLabel="Which alerts to show"
        value=${onlyUnread ? 'unread' : 'all'}
        onChange=${(v) => update({ show: v })}
        options=${[{ value: 'unread', label: 'Unread', count: data ? unread : undefined }, { value: 'all', label: 'Everything' }]}
      />
    <//>
    ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
    <${Panel} flush=${true}>
      ${list.loading && !data
        ? html`<ul class="mcsh-staff-alerts__list" aria-busy="true">${[0, 1, 2].map((i) => html`<li key=${i} class="mcsh-staff-alerts__item"><div class="mcsh-skel mcsh-staff-alerts__skel" aria-hidden="true"></div></li>`)}</ul>`
        : items.length === 0
          ? empty
          : html`
            <ul class=${cx('mcsh-staff-alerts__list', list.loading && 'is-loading')} aria-busy=${list.loading ? 'true' : undefined}>
              ${items.map((item) => html`<${NotificationItem} key=${item.id} item=${item} busy=${busy === String(item.id)} onRead=${markRead} />`)}
            </ul>
          `}
      ${data && Number(data.total) > PAGE && html`
        <div class="mcsh-staff-alerts__foot">
          <${Pagination} offset=${offset} limit=${PAGE} total=${data.total} onPageChange=${(next) => update({ offset: next })} />
        </div>
      `}
    <//>
  `;
}

// --- Rules ---------------------------------------------------------------------------------

/** A whole number with its unit beside it: the number box a kind's parameter needs. */
function NumberField({ id, label, hint, error, suffix, min, max, value, onChange, disabled }) {
  return html`
    <div class=${cx('mcsh-field', 'mcsh-staff-field', error && 'is-invalid')}>
      <label class="mcsh-label mcsh-staff-field__label" for=${id}>${label}</label>
      <div class="mcsh-staff-numfield">
        <${TextInput} id=${id} type="number" inputmode="numeric" step="1" min=${min} max=${max} value=${value} onChange=${onChange} disabled=${disabled}
          invalid=${Boolean(error)} aria-describedby=${`${id}-note`} class="mcsh-staff-numfield__input" />
        ${suffix && html`<span class="mcsh-staff-numfield__suffix">${suffix}</span>`}
      </div>
      ${error ? html`<p id=${`${id}-note`} class="mcsh-error-text" role="alert">${error}</p>` : hint && html`<p id=${`${id}-note`} class="mcsh-hint">${hint}</p>`}
    </div>
  `;
}

const CHANNEL_HELP = {
  in_app: 'Shows in the bell and on the Notifications tab.',
  email: 'Sends the alert to the addresses you list.',
  discord: 'Posts the alert to a Discord channel through a webhook.',
};

/**
 * The editor for one rule: its name, the numbers its kind takes, where it
 * goes, how long it stays quiet after firing, and whether it is on. A new rule
 * is made from a kind; an existing one keeps its kind. Mistakes read in the
 * API's own words, under the field they belong to when they name one and
 * above the form when they do not.
 */
function RuleEditor({ kind, rule, onClose, onSaved, onTest }) {
  const [form, setForm] = useState(() => (rule ? formFromRule(rule, kind) : emptyForm(kind)));
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const errors = tried ? formErrors(form, kind) : {};
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setParam = (key, value) => setForm((f) => ({ ...f, params: { ...f.params, [key]: value } }));
  const toggleChannel = (key, on) => setForm((f) => ({ ...f, channels: on ? [...new Set([...f.channels, key])] : f.channels.filter((c) => c !== key) }));
  const has = (key) => form.channels.includes(key);

  const save = async (e) => {
    e?.preventDefault();
    setTried(true);
    setProblem('');
    if (Object.keys(formErrors(form, kind)).length) return;
    setBusy('save');
    try {
      const body = ruleBody(form, kind);
      const out = rule
        ? await staffApi.patch(`staff/alerts/rules/${encodeURIComponent(rule.id)}`, body)
        : await staffApi.post('staff/alerts/rules', body);
      showToast(rule ? `Alert “${body.name}” saved` : `Alert “${body.name}” added`);
      onSaved(out);
    } catch (err) {
      setProblem(describe(err));
    } finally {
      setBusy('');
    }
  };

  const test = async () => {
    setBusy('test');
    try {
      await onTest(rule);
    } finally {
      setBusy('');
    }
  };

  const discordReady = form.discordSet && !form.replaceDiscord;
  const idFor = (name) => `alert-${name}`;

  return html`
    <${StaffModal}
      title=${rule ? 'Edit alert' : 'Add an alert'}
      subtitle=${kind?.label || humanize(form.kind)}
      icon="bell"
      size="lg"
      busy=${Boolean(busy)}
      onClose=${onClose}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${Boolean(busy)}>Cancel<//>
        ${rule && html`<${Button} icon="send" onClick=${test} loading=${busy === 'test'} disabled=${busy === 'save'} title="Sends a test of the saved alert to every place it goes">Send a test<//>`}
        <${Button} type="submit" form="alert-editor" variant="accent" icon="save" loading=${busy === 'save'} disabled=${busy === 'test'}>${rule ? 'Save changes' : 'Add alert'}<//>
      `}
    >
      <form id="alert-editor" class="mcsh-stack" onSubmit=${save} noValidate>
        ${problem && html`<${Callout} tone="danger" compact>${problem}<//>`}
        ${kind?.description && html`<p class="mcsh-quiet mcsh-sm">${kind.description}</p>`}

        <${Field} label="Name" id=${idFor('name')} hint="How it appears in the list and in the bell." error=${errors.name}>
          <${TextInput} maxlength=${NAME_MAX} value=${form.name} onChange=${(v) => set({ name: v })} disabled=${busy === 'save'} data-autofocus="true" autocomplete="off" />
        <//>

        <div class="mcsh-staff-grid mcsh-staff-grid--pair">
          ${asList(kind?.params).map((p) => html`
            <${NumberField} key=${p.key} id=${idFor(`param-${p.key}`)} label=${p.label} suffix=${p.suffix}
              min=${p.min} max=${p.max} hint=${`From ${num(p.min)} to ${num(p.max)}`} error=${errors.params?.[p.key]}
              value=${form.params[p.key] ?? ''} onChange=${(v) => setParam(p.key, v)} disabled=${busy === 'save'} />
          `)}
        </div>

        <fieldset class="mcsh-staff-alerts__where">
          <legend>Where it goes</legend>
          ${CHANNELS.map((c) => html`
            <div key=${c.key} class="mcsh-staff-alerts__channel">
              <${Toggle} label=${c.label} description=${CHANNEL_HELP[c.key]} checked=${has(c.key)} onChange=${(on) => toggleChannel(c.key, on)} disabled=${busy === 'save'} />
              ${c.key === 'email' && has('email') && html`
                <${Field} label="Recipients" id=${idFor('recipients')} hint=${`Separate addresses with commas or put one on each line. Up to ${RECIPIENTS_MAX}.`} error=${errors.recipients}>
                  <${TextArea} rows=${3} maxlength=${2400} value=${form.recipients} onChange=${(v) => set({ recipients: v })} disabled=${busy === 'save'} placeholder="billing@example.com" spellcheck="false" />
                <//>
              `}
              ${c.key === 'discord' && has('discord') && (discordReady
                ? html`
                  <div class="mcsh-staff-alerts__webhook">
                    <${StatusPill} status="active" label="Webhook set" size="sm" />
                    <${Button} size="sm" onClick=${() => set({ replaceDiscord: true })} disabled=${busy === 'save'}>Replace webhook…<//>
                  </div>`
                : html`
                  <${Field} label=${form.discordSet ? 'New webhook address' : 'Webhook address'} id=${idFor('discord')} hint="Never shown again after you save." error=${errors.discord}>
                    <${TextInput} type="url" maxlength=${300} value=${form.discord} onChange=${(v) => set({ discord: v })} disabled=${busy === 'save'} placeholder="https://discord.com/api/webhooks/…" autocomplete="off" spellcheck="false" />
                  <//>`)}
            </div>
          `)}
          ${errors.channels && html`<p class="mcsh-error-text" role="alert">${errors.channels}</p>`}
        </fieldset>

        <div class="mcsh-staff-grid mcsh-staff-grid--pair">
          <${NumberField} id=${idFor('cooldown')} label="Quiet after firing" suffix="minutes" min=${COOLDOWN_MIN} max=${COOLDOWN_MAX}
            hint=${`The least time between two alerts, ${num(COOLDOWN_MIN)} to ${num(COOLDOWN_MAX)} minutes.`} error=${errors.cooldown}
            value=${form.cooldown} onChange=${(v) => set({ cooldown: v })} disabled=${busy === 'save'} />
        </div>

        <${Toggle} label="Alert is on" description="A paused alert keeps its settings and stops checking." checked=${form.enabled} onChange=${(on) => set({ enabled: on })} disabled=${busy === 'save'} />
      </form>
    <//>
  `;
}

function ChannelPills({ rule }) {
  const channels = Array.isArray(rule.channels) ? rule.channels : [];
  return html`
    <span class="mcsh-staff-rules__channels">
      ${channels.map((key) => {
        const email = key === 'email' && Array.isArray(rule.recipients) && rule.recipients.length;
        const label = CHANNELS.find((c) => c.key === key)?.label || humanize(key);
        return html`<${StatusPill} key=${key} status="draft" label=${label} size="sm" dot=${false} title=${email ? `${rule.recipients.length} recipient${rule.recipients.length === 1 ? '' : 's'}: ${rule.recipients.join(', ')}` : undefined} />`;
      })}
    </span>
  `;
}

function RuleRow({ rule, kind, canManage, busy, onTest, onToggle, onEdit, onDelete }) {
  const on = rule.enabled !== false;
  const reason = canManage ? undefined : MANAGE_REASON;
  const working = busy === rule.id;
  return html`
    <li class=${cx('mcsh-staff-rules__item', !on && 'is-paused')}>
      <div class="mcsh-staff-rules__main">
        <p class="mcsh-staff-rules__name">
          <strong title=${rule.name}>${rule.name}</strong>
          <${StatusPill} status=${on ? 'active' : 'paused'} label=${on ? 'On' : 'Paused'} size="sm" />
        </p>
        <p class="mcsh-staff-rules__watch">${kind?.label || humanize(rule.kind)} · ${phraseFor(kind, rule.params)}</p>
        <p class="mcsh-staff-rules__meta" title=${checkedTitle(rule)}>${checkedLine(rule)}</p>
        <${ChannelPills} rule=${rule} />
      </div>
      <div class="mcsh-staff-rules__actions">
        <${Button} size="sm" icon="send" disabledReason=${reason} disabled=${working} onClick=${() => onTest(rule)}>Test<//>
        <${Button} size="sm" icon=${on ? 'pause' : 'play'} disabledReason=${reason} disabled=${working} onClick=${() => onToggle(rule)}>${on ? 'Pause' : 'Resume'}<//>
        <${Button} size="sm" icon="pencil" disabledReason=${reason} disabled=${working || !kind} title=${kind ? undefined : 'The numbers this alert takes have not loaded yet'} onClick=${() => onEdit(rule)}>Edit<//>
        ${canManage
          ? html`<${Menu} ariaLabel=${`More for ${rule.name}`} disabled=${working} items=${[{ label: 'Delete…', icon: 'trash', danger: true, onClick: () => onDelete(rule) }]} />`
          : html`<${IconButton} icon="more-vertical" label=${`More for ${rule.name}`} disabledReason=${MANAGE_REASON} />`}
      </div>
    </li>
  `;
}

function KindCard({ kind, me, canManage, onAdd }) {
  const level = levelOfRole(kind.min_role);
  const readable = can(me, level);
  const note = readable ? '' : needsRole(level);
  const reason = !canManage ? MANAGE_REASON : note || undefined;
  return html`
    <li class="mcsh-staff-kinds__card">
      <div class="mcsh-staff-kinds__copy">
        <strong>${kind.label}</strong>
        <p class="mcsh-quiet mcsh-sm">${kind.description}</p>
        ${kind.source && html`<p class="mcsh-staff-kinds__source">Reads from ${humanize(kind.source)}</p>`}
        ${note && html`<p class="mcsh-staff-kinds__note">${note}</p>`}
      </div>
      <${Button} size="sm" icon="plus" disabledReason=${reason} onClick=${() => onAdd(kind)}>Add alert…<//>
    </li>
  `;
}

function RulesTab({ me, canManage, onUnreadMayHaveChanged }) {
  const rules = useLoad(() => staffApi.get('staff/alerts/rules'), []);
  const kinds = useLoad(() => staffApi.get('staff/alerts/kinds'), []);
  const { confirm, modal } = useStaffConfirm();
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(0);
  const kindList = asList(kinds.data?.kinds);
  const rows = asList(rules.data?.rules);

  const test = async (rule) => {
    setBusy(rule.id);
    try {
      const out = await staffApi.post(`staff/alerts/rules/${encodeURIComponent(rule.id)}/test`);
      showToast(testSummary(out), out?.sent?.length ? 'ok' : 'info');
      rules.reload();
      onUnreadMayHaveChanged?.();
    } catch (err) {
      fail(`test ${rule.name}`, err);
    } finally {
      setBusy(0);
    }
  };

  const toggle = async (rule) => {
    const turnOn = rule.enabled === false;
    setBusy(rule.id);
    try {
      await staffApi.patch(`staff/alerts/rules/${encodeURIComponent(rule.id)}`, { enabled: turnOn });
      showToast(`${rule.name} ${turnOn ? 'resumed' : 'paused'}`);
      await rules.reload();
    } catch (err) {
      fail(`${turnOn ? 'resume' : 'pause'} ${rule.name}`, err);
    } finally {
      setBusy(0);
    }
  };

  const remove = async (rule) => {
    const ok = await confirm({
      title: `Delete ${rule.name}?`,
      body: html`<p>It stops checking at once. Alerts it already sent stay in the Notifications list.</p>`,
      confirmLabel: 'Delete alert',
      danger: true,
      icon: 'trash',
    });
    if (!ok) return;
    setBusy(rule.id);
    try {
      await staffApi.delete(`staff/alerts/rules/${encodeURIComponent(rule.id)}`);
      showToast(`${rule.name} deleted`);
      await rules.reload();
    } catch (err) {
      fail(`delete ${rule.name}`, err);
    } finally {
      setBusy(0);
    }
  };

  const saved = () => { setEditing(null); rules.reload(); };

  return html`
    ${rules.error && html`<${LoadError} message=${rules.error} onRetry=${rules.reload} />`}
    <${StaffGate} ready=${!rules.loading && !kinds.loading} wait=${html`<${StaffWait} rows=${5} height="4rem" toolbar=${false} />`}>
    <${Panel} icon="sliders" title="Alert rules" subtitle=${rows.length ? `${num(rows.length)} watching` : 'Nothing is watched yet'} flush=${true}>
      ${rules.loading && !rules.data
        ? html`<ul class="mcsh-staff-rules" aria-busy="true">${[0, 1].map((i) => html`<li key=${i} class="mcsh-staff-rules__item"><div class="mcsh-skel mcsh-staff-alerts__skel" aria-hidden="true"></div></li>`)}</ul>`
        : rows.length === 0
          ? html`<${EmptyState} icon="bell" title="No alerts set up yet"
              body=${canManage ? 'An alert watches a figure and tells you when it crosses a limit. Pick one below to start.' : 'An alert watches a figure and tells you when it crosses a limit. Billing and up add them.'} />`
          : html`
            <ul class="mcsh-staff-rules">
              ${rows.map((rule) => html`
                <${RuleRow} key=${rule.id} rule=${rule} kind=${kindOf(kindList, rule.kind)} canManage=${canManage} busy=${busy}
                  onTest=${test} onToggle=${toggle} onEdit=${(r) => setEditing({ rule: r })} onDelete=${remove} />
              `)}
            </ul>
          `}
    <//>

    <${StaffSection} icon="plus-circle" title="Add an alert" description="Each one watches a figure the console already shows, with the limit you choose." />
    ${kinds.error && html`<${LoadError} message=${kinds.error} onRetry=${kinds.reload} />`}
    ${kinds.loading && !kinds.data
      ? html`<div class="mcsh-skel mcsh-staff-kinds__skel" aria-hidden="true"></div>`
      : html`
        <ul class="mcsh-staff-kinds">
          ${kindList.map((kind) => html`<${KindCard} key=${kind.kind} kind=${kind} me=${me} canManage=${canManage} onAdd=${(k) => setEditing({ kind: k })} />`)}
        </ul>
      `}
    <//>

    ${editing && html`
      <${RuleEditor}
        kind=${editing.rule ? kindOf(kindList, editing.rule.kind) : editing.kind}
        rule=${editing.rule}
        onClose=${() => setEditing(null)}
        onSaved=${saved}
        onTest=${test}
      />
    `}
    ${modal}
  `;
}

// --- the page --------------------------------------------------------------------------------

const TAB_LIST = [
  { key: 'notifications', label: 'Notifications', icon: 'bell' },
  { key: 'rules', label: 'Rules', icon: 'sliders' },
];

export function StaffAlertsPage() {
  const meLate = useLoad(() => fetchMe(), []);
  const me = useMe() || meLate.data;
  const canRead = can(me, 'tier1');
  const canManage = can(me, MANAGE);
  const [tab, setTab] = useTab(TAB_LIST, 'notifications');
  const { filters, update } = useUrlFilters({ show: 'all', offset: 0 });
  const onlyUnread = filters.show === 'unread';
  const offset = Number(filters.offset) || 0;
  const list = useLoad(
    () => staffApi.get(`staff/notifications?unread_only=${onlyUnread ? 'true' : 'false'}&limit=${PAGE}&offset=${offset}`),
    [onlyUnread, offset],
  );
  const unread = Number(list.data?.unread);
  useEffect(() => {
    if (Number.isFinite(unread)) announceUnread(unread);
  }, [unread]);

  const active = tab === 'rules' && !canRead && me ? 'notifications' : tab;
  const tabs = TAB_LIST.filter((t) => t.key !== 'rules' || canRead || !me).map((t) => (t.key === 'notifications' && Number.isFinite(unread) ? { ...t, count: unread } : t));

  return html`
    <${StaffPage}
      icon="bell"
      title="Alerts"
      subtitle="What fired, and what the console watches for you"
      onRefresh=${list.reload}
      refreshing=${list.loading && Boolean(list.data)}
    >
      <${Tabs} tabs=${tabs} value=${active} onChange=${setTab} ariaLabel="Alerts" />
      ${active === 'rules' && canRead
        ? html`<${RulesTab} me=${me} canManage=${canManage} onUnreadMayHaveChanged=${() => list.reload()} />`
        : html`<${NotificationsTab} canManage=${canManage} onRules=${() => setTab('rules')} filters=${filters} update=${update} list=${list} onChanged=${list.reload} />`}
    <//>
  `;
}
