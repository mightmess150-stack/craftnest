/**
 * Marketing › Email flows: the six automatic emails a brand can turn on, each with its settings, its counts and a
 * test send to the member, and the log of every email a flow scheduled.
 *
 * Every route is under `staff/marketing/flows` and needs an admin. `GET` answers the six flows in the API's
 * order with `fields[]` (what a form asks: `int` with `min` and `max`, or `coupon`), `blocked` (why a flow cannot
 * send even when on) and `stats`; `PUT {key}` takes `enabled` and `config` and answers `{ flow, changed }`;
 * `GET messages` is the log; `POST {key}/test` sends the sample to the member's own address (10 an hour). A
 * refusal about one input answers `422 { detail, field }`, where `field` is `enabled` or `config.<key>`.
 *
 * What the tab decides without drawing is in `lib/staff-marketing-audience.js`.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from './toast.js';
import { Select } from './select.js';
import { can } from '../lib/staff-view.js';
import {
  Button, Callout, DataTable, EmptyState, Field, LoadError, Menu, Panel, RowSub, RowTitle, StaffGate, StaffSection, StaffWait, StatusPill, TextInput, Toggle, Toolbar,
  Link, ago, customerHref, describe, needsRole, num, useStaffConfirm, useUrlFilters, when,
} from './staff-ui.js';
import {
  COUPON_MAX, FLOW_STATUSES, LOG_FILTERS, LOG_PAGE, changedKeys, configBody, draftOf, fieldOf, flowsOf, kindPill, limitSentence, logQuery, logReason,
  messagesOf, problemsOf, statusPill, stepWords, testSentence, textOf, turnOnBody, useRead,
} from '../lib/staff-marketing-audience.js';

const html = htm.bind(h);

const BASE = 'staff/marketing/flows';
const NOTE = 'Service flows are about a customer\'s own order, so they need no marketing consent. Marketing flows reach only customers who agreed to marketing email. Every flow skips addresses on the unsubscribe list, and a customer gets at most one flow email in 3 days.';
const STATUS_OPTIONS = [{ value: '', label: 'Every status' }, ...FLOW_STATUSES.map((value) => ({ value, label: statusPill(value).label }))];

/** The counts under a flow's settings. */
function Counts({ stats }) {
  const cells = [
    ['Scheduled', stats.scheduled], ['Sent', stats.sent], ['Skipped', stats.skipped], ['Failed', stats.failed, stats.failed > 0], ['Canceled', stats.canceled],
  ];
  return html`
    <dl class="mcsh-staff-flows__counts">
      ${cells.map(([label, value, bad]) => html`
        <div key=${label} class="mcsh-staff-flows__count">
          <dt>${label}</dt>
          <dd class=${bad ? 'is-bad' : ''}>${num(value)}</dd>
        </div>
      `)}
      <div class="mcsh-staff-flows__count">
        <dt>Last sent</dt>
        <dd title=${stats.last_sent_at ? when(stats.last_sent_at) : undefined}>${stats.last_sent_at ? ago(stats.last_sent_at) : '—'}</dd>
      </div>
    </dl>
  `;
}

/** One flow: its switch, settings, counts and the test send. */
function FlowCard({ flow, canEdit, busy, onToggle, onSave, onTest, onSeeLog }) {
  const [draft, setDraft] = useState(() => draftOf(flow));
  const [errors, setErrors] = useState({});
  const sig = JSON.stringify(flow.config);
  const seen = useRef(sig);
  const reason = canEdit ? '' : needsRole('admin');

  useEffect(() => {
    if (seen.current === sig) return;
    seen.current = sig;
    setDraft(draftOf(flow));
    setErrors({});
  }, [sig]);

  const edit = (key, value) => {
    setDraft((now) => ({ ...now, [key]: value }));
    setErrors((now) => (now[key] ? { ...now, [key]: undefined } : now));
  };
  const dirty = changedKeys(flow, draft).length > 0;
  const mine = (what) => busy === `${what}:${flow.key}`;

  const submit = async (e) => {
    e.preventDefault();
    if (!canEdit || busy || !dirty) return;
    const problems = problemsOf(flow, draft);
    setErrors(problems);
    if (Object.keys(problems).length) return;
    const refused = await onSave(flow, configBody(flow, draft));
    if (refused) setErrors(refused);
  };

  const steps = stepWords(flow);
  const pill = kindPill(flow.kind);
  return html`
    <form class="mcsh-staff-flows__card" noValidate onSubmit=${submit}>
      <${Panel} id=${`flow-${flow.key}`} icon="zap" title=${flow.label}
        action=${html`
          <span class="mcsh-staff-flows__head">
            <${StatusPill} status=${pill.status} label=${pill.label} size="sm" />
            <${Toggle} checked=${flow.enabled} onChange=${(on) => onToggle(flow, on)} aria-label=${`${flow.label} flow`}
              disabled=${!canEdit || Boolean(busy) || (Boolean(flow.blocked) && !flow.enabled)} title=${flow.blocked && !flow.enabled ? flow.blocked : undefined} />
          </span>
        `}
        footer=${html`
          <span class="mcsh-staff-flows__foot-start">
            ${steps.length > 1
              ? html`<${Menu} label="Send a test to me" icon="send" variant="outline" size="sm" align="left" disabled=${!canEdit || Boolean(busy)}
                  items=${steps.map((text, i) => ({ label: text, onClick: () => onTest(flow, String(i + 1)) }))} />`
              : html`<${Button} size="sm" variant="outline" icon="send" loading=${mine('test')} disabled=${Boolean(busy) && !mine('test')} disabledReason=${reason}
                  onClick=${() => onTest(flow, '1')}>Send a test to me<//>`}
            <${Button} size="sm" variant="ghost" icon="mail" onClick=${() => onSeeLog(flow)}>See its emails<//>
          </span>
          ${dirty && html`<${Button} size="sm" variant="ghost" onClick=${() => { setDraft(draftOf(flow)); setErrors({}); }} disabled=${Boolean(busy)}>Discard<//>`}
          ${dirty && html`<${Button} type="submit" size="sm" variant="accent" icon="save" loading=${mine('save')} disabledReason=${reason}>Save settings<//>`}
        `}
      >
        <p class="mcsh-quiet mcsh-sm mcsh-staff-flows__about">${flow.description}</p>
        ${flow.blocked && html`
          <${Callout} tone="warn" icon="lock" compact
            actions=${flow.key === 'review_invite' ? html`<${Button} size="sm" variant="outline" href="/staff/marketing?tab=reviews">Open Reviews<//>` : undefined}>
            ${flow.blocked}
          <//>
        `}
        ${flow.fields.length > 0 && html`
          <div class="mcsh-staff-flows__fields">
            ${flow.fields.map((f) => html`
              <${Field} key=${f.key} label=${f.label} error=${errors[f.key]}
                hint=${f.kind === 'int' ? `${f.hint} From ${f.min} to ${f.max}.`.trim() : f.hint}>
                ${f.kind === 'int'
                  ? html`<${TextInput} type="number" min=${f.min} max=${f.max} maxlength=${String(f.max).length} step="1" value=${draft[f.key]} disabled=${!canEdit || Boolean(busy)} onChange=${(v) => edit(f.key, v)} />`
                  : html`<${TextInput} mono value=${draft[f.key]} maxlength=${COUPON_MAX} placeholder="WINBACK10" autocomplete="off" spellcheck=${false} disabled=${!canEdit || Boolean(busy)} onChange=${(v) => edit(f.key, v)} />`}
              <//>
            `)}
          </div>
        `}
        <${Counts} stats=${flow.stats} />
      <//>
    </form>
  `;
}

/** The log of every email the flows scheduled, with a flow and a status filter. */
function LogPanel({ read, flows, filters, update, reset }) {
  const answer = read.data ? messagesOf(read.data) : null;
  const rows = answer ? answer.rows : [];
  const labels = Object.fromEntries(flows.map((f) => [f.key, f.label]));
  const filtered = Boolean(filters.log_flow || filters.log_status);
  const chips = [
    filters.log_flow && { key: 'flow', label: labels[filters.log_flow] || filters.log_flow, onRemove: () => update({ log_flow: '' }) },
    filters.log_status && { key: 'status', label: statusPill(filters.log_status).label, onRemove: () => update({ log_status: '' }) },
  ].filter(Boolean);

  const columns = [
    {
      key: 'email', label: 'Address',
      render: (r) => html`<${RowTitle}>${textOf(r.email, '—')}<//><${RowSub}>${labels[r.flow] || textOf(r.flow, '—')} · Email ${r.step ?? 1}<//>`,
    },
    {
      key: 'status', label: 'Status',
      render: (r) => {
        const pill = statusPill(r.status);
        const why = logReason(r.error);
        return html`<${StatusPill} status=${pill.status} label=${pill.label} size="sm" />${why && html`<p class="mcsh-staff-flows__reason">${why}</p>`}`;
      },
    },
    { key: 'scheduled_at', label: 'Due', render: (r) => html`<span title=${when(r.scheduled_at)}>${ago(r.scheduled_at)}</span>` },
    { key: 'sent_at', label: 'Sent', hideBelow: 'md', render: (r) => (r.sent_at ? html`<span title=${when(r.sent_at)}>${ago(r.sent_at)}</span>` : '—') },
    {
      key: 'customer', label: 'Customer', hideBelow: 'lg',
      render: (r) => (r.customer_id ? html`<${Link} href=${customerHref(r.customer_id)}>Customer #${r.customer_id}<//>` : '—'),
    },
  ];

  return html`
    <${Panel} id="flows-log" icon="mail" title="Email log" subtitle="Every email a flow scheduled, newest first." flush>
      <${Toolbar} active=${chips} onReset=${filtered ? reset : undefined} count=${answer ? answer.total : undefined} countLabel=${answer?.total === 1 ? 'email' : 'emails'}>
        <div class="mcsh-staff-toolbar__picks">
          <${Select} value=${filters.log_flow} onChange=${(v) => update({ log_flow: v })} aria-label="Flow" class="mcsh-staff-pick"
            options=${[{ value: '', label: 'Every flow' }, ...flows.map((f) => ({ value: f.key, label: f.label }))]} />
          <${Select} value=${filters.log_status} onChange=${(v) => update({ log_status: v })} aria-label="Status" class="mcsh-staff-pick" options=${STATUS_OPTIONS} />
        </div>
      <//>
      <${DataTable} rows=${rows} rowKey=${(r) => r.id} columns=${columns} stack=${true} loading=${read.loading && !answer}
        emptyIcon="mail" emptyTitle=${filtered ? 'No emails match these filters' : 'No emails in the log yet'}
        emptyBody=${filtered ? 'Clear a filter to widen the view.' : 'A flow adds an email here when it becomes due. Turn a flow on above.'}
        emptyAction=${filtered ? html`<${Button} size="sm" variant="outline" onClick=${reset}>Clear filters<//>` : undefined}
        pagination=${{ offset: filters.log_offset, limit: LOG_PAGE, total: answer ? answer.total : 0, onPageChange: (offset) => update({ log_offset: offset }, true) }} />
    <//>
  `;
}

/** Marketing › Email flows. `me` is the signed-in member; only an admin changes anything. */
export function FlowsTab({ me }) {
  const canEdit = Boolean(me) && can(me, 'admin');
  const { filters, update, reset } = useUrlFilters(LOG_FILTERS);
  const flowsRead = useRead(BASE);
  const flows = useMemo(() => flowsOf(flowsRead.data), [flowsRead.data]);
  const flowKeys = useMemo(() => flows.map((f) => f.key), [flows]);
  const logRead = useRead(`${BASE}/messages?${logQuery(filters, flowKeys)}`);
  const [busy, setBusy] = useState('');
  const { confirm, modal } = useStaffConfirm();

  const setFilters = (patch, paging) => update(paging ? patch : { log_offset: 0, ...patch });

  const replace = (answer) => {
    if (!answer?.flow || !flowsRead.data) return;
    flowsRead.set({ ...flowsRead.data, flows: flowsRead.data.flows.map((f) => (f.key === answer.flow.key ? answer.flow : f)) });
  };

  const toggle = async (flow, on) => {
    if (on) {
      const yes = await confirm({ title: `Turn on ${flow.label}?`, body: html`<p>${turnOnBody(flow)}</p>`, confirmLabel: 'Turn on', icon: 'zap' });
      if (!yes) return;
    }
    setBusy(`toggle:${flow.key}`);
    try {
      const answer = await staffApi.put(`${BASE}/${flow.key}`, { enabled: on });
      replace(answer);
      showToast(`${flow.label} turned ${on ? 'on' : 'off'}`, 'success');
    } catch (err) {
      showToast(`Could not turn ${on ? 'on' : 'off'} ${flow.label} · ${describe(err)}`, 'error');
      flowsRead.reload();
    } finally {
      setBusy('');
    }
  };

  const save = async (flow, config) => {
    setBusy(`save:${flow.key}`);
    try {
      const answer = await staffApi.put(`${BASE}/${flow.key}`, { config });
      replace(answer);
      const changed = Array.isArray(answer?.changed) ? answer.changed.length : 0;
      showToast(changed ? `${flow.label} settings saved` : `${flow.label} already had these settings`, 'success');
      return null;
    } catch (err) {
      const field = fieldOf(err, flow.fields.map((f) => f.key));
      if (field) return { [field]: describe(err) };
      showToast(`Could not save ${flow.label} · ${describe(err)}`, 'error');
      return null;
    } finally {
      setBusy('');
    }
  };

  const test = async (flow, step) => {
    setBusy(`test:${flow.key}`);
    try {
      const answer = await staffApi.post(`${BASE}/${flow.key}/test`, { step });
      showToast(testSentence(answer, flow), 'success');
    } catch (err) {
      const said = err?.status === 429 ? limitSentence(err, describe(err)) : describe(err);
      showToast(`Could not send the ${flow.label} test · ${said}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const seeLog = (flow) => {
    setFilters({ log_flow: flow.key, log_status: '' });
    requestAnimationFrame(() => document.getElementById('flows-log')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  };

  const refused = flowsRead.status === 403 || flowsRead.status === 404 ? flowsRead.status : 0;
  if (refused === 403) {
    return html`
      <div class="mcsh-staff-flows">
        <${StaffSection} icon="zap" title="Email flows" />
        <${EmptyState} icon="lock" title="Admins change these" body="Only an admin can read or change email flows. Ask one of them for what you need." />
      </div>
    `;
  }
  if (refused === 404) {
    return html`
      <div class="mcsh-staff-flows">
        <${StaffSection} icon="zap" title="Email flows" />
        <${EmptyState} icon="zap" title="Email flows are not available on this server" body="The server did not answer with email flows." />
      </div>
    `;
  }

  const failed = [flowsRead, logRead].find((r) => r.error && r.status !== 403 && r.status !== 404);
  return html`
    <div class="mcsh-staff-flows">
      <${StaffSection} icon="zap" title="Email flows" description="Automatic emails we send for you when something happens to a customer, and a log of what went out." />
      <${Callout} tone="info" compact>${NOTE}<//>
      ${failed && html`<${LoadError} message=${describe(failed.error)} onRetry=${() => { flowsRead.reload(); logRead.reload(); }} />`}
      <${StaffGate} ready=${Boolean(flowsRead.data || flowsRead.error)} wait=${html`<${StaffWait} rows=${8} height="3rem" toolbar=${false} />`}>
        <div class="mcsh-staff-flows__stack">
          ${flows.map((flow) => html`
            <${FlowCard} key=${flow.key} flow=${flow} canEdit=${canEdit} busy=${busy} onToggle=${toggle} onSave=${save} onTest=${test} onSeeLog=${seeLog} />
          `)}
        </div>
        <${LogPanel} read=${logRead} flows=${flows} filters=${filters} update=${setFilters} reset=${reset} />
      <//>
      ${modal}
    </div>
  `;
}
