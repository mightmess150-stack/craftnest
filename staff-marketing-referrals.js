/**
 * Marketing › Referrals: the referral program, its referrals and its partner
 * codes.
 *
 * `GET` and `PUT staff/marketing/referrals/settings` read and change the
 * program (a save sends only the settings that changed, and a refused value
 * comes back as `{ detail, field }`). `GET staff/marketing/referrals` lists the
 * referrals with `totals` for the whole program, and `POST {id}/void` voids a
 * pending or qualified one with a reason. `GET staff/marketing/referrals/codes`
 * lists partner codes, `POST` makes one for a customer (found by email) and
 * `PATCH codes/{id}` stops, restarts or changes it. Admins and owners use this
 * tab: a 403 says admins change these, a 404 an older server.
 *
 * What a field takes and how an answer is read are in `lib/staff-marketing.js`,
 * which node tests.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from './toast.js';
import { can, invoiceHref } from '../lib/staff-view.js';
import {
  CODE_PAGE, COMMISSION_BP, REFERRAL_PAGE, REFERRAL_STATUSES, SETTING_LABELS, blankPartner, bpToPercent, canVoid, changedSettings, codeStats, commissionText, partnerBody,
  partnerFieldOf, partnerProblems, percentToBp, rangeText, readCodes, readReferrals, readSettings, referralNote, referralPill, referralsQuery, refusalOf, rewardText,
  settingFieldOf, settingsBody, settingsProblems, settingsWords, walletText,
} from '../lib/staff-marketing.js';
import {
  Avatar, Button, Callout, ChoiceCard, CopyText, CustomerLink, DataTable, EmptyState, Field, Link, LoadError, Panel, RowSub, SearchField, Segmented, Stat, StatStrip,
  StaffGate, StaffModal, StaffWait, StatusPill, TextInput, Toggle, Toolbar, customerName, describe, num, useLoad, useStaffConfirm, useUrlFilters,
} from './staff-ui.js';

const html = htm.bind(h);

const PATH = 'staff/marketing/referrals';

/** A read that a role or an older server refuses answers its refusal, so the tab can say so instead of showing an error. */
const guarded = (path) => staffApi.get(path).catch((err) => {
  const refusal = refusalOf(err);
  if (refusal) return { refused: refusal };
  throw err;
});

const STATUS_FILTERS = [
  { value: '', label: 'All' },
  ...REFERRAL_STATUSES.map((value) => ({ value, label: referralPill(value).label })),
];

function Refused({ kind }) {
  if (kind === 'forbidden') {
    return html`<${EmptyState} icon="lock" title="Admins change these" body="The referral program is for admin and owner members. Ask one of them for what you need." />`;
  }
  return html`<${EmptyState} icon="gift" title="Not available on this server" body="This server does not have the referral program yet." />`;
}

/** The program's settings: a switch, three amounts, two limits and a rule about paid ads. Save appears when something changed. */
function SettingsCard({ settings, onSaved }) {
  const [form, setForm] = useState(settings.form);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const root = useRef(null);
  const alive = useRef(true);
  const dirtyRef = useRef(false);
  const changed = changedSettings(form, settings.form);
  const dirty = changed.length > 0;
  dirtyRef.current = dirty;

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    if (!dirtyRef.current) setForm(settings.form);
  }, [settings]);

  const edit = (key, value) => {
    setForm((now) => ({ ...now, [key]: value }));
    setErrors((now) => (now[key] ? { ...now, [key]: undefined } : now));
  };
  const focusProblem = () => requestAnimationFrame(() => root.current?.querySelector('[aria-invalid="true"]')?.focus());

  const submit = async (e) => {
    e.preventDefault();
    if (!dirty || busy) return;
    const found = settingsProblems(form, settings.limits);
    const mine = Object.fromEntries(Object.entries(found).filter(([key]) => changed.includes(key)));
    setErrors(mine);
    if (Object.keys(mine).length) {
      focusProblem();
      return;
    }
    setBusy(true);
    try {
      const answer = await staffApi.put(`${PATH}/settings`, settingsBody(form, settings.form));
      const next = readSettings(answer);
      setForm(next.form);
      setErrors({});
      onSaved(next);
      const flipped = changed.length === 1 && changed[0] === 'enabled';
      showToast(flipped ? `Referral program turned ${next.form.enabled ? 'on' : 'off'}` : 'Referral settings saved', 'success');
    } catch (err) {
      const field = settingFieldOf(err);
      if (field) {
        setErrors({ [field]: describe(err) });
        focusProblem();
      } else {
        showToast(`Could not save the referral settings · ${describe(err)}`, 'error');
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const range = (key) => rangeText(settings.limits[key]);
  const amount = (key, hint) => html`
    <${Field} label=${SETTING_LABELS[key]} hint=${hint} error=${errors[key]}>
      <${TextInput} mono name=${key} inputmode="decimal" value=${form[key]} maxlength=${9} autocomplete="off" onChange=${(v) => edit(key, v)} />
    <//>
  `;
  const whole = (key, hint) => html`
    <${Field} label=${SETTING_LABELS[key]} hint=${hint} error=${errors[key]}>
      <${TextInput} mono name=${key} inputmode="numeric" value=${form[key]} maxlength=${3} autocomplete="off" onChange=${(v) => edit(key, v)} />
    <//>
  `;

  return html`
    <form ref=${root} class="mcsh-staff-ref__form" noValidate onSubmit=${submit}>
      <${Panel} id="referral-settings" icon="gift" title="Program settings" subtitle=${`Amounts are wallet credit in ${settings.currency}.`}
        footer=${html`
          <span class=${`mcsh-staff-ref__state${dirty ? ' is-dirty' : ''}`}>${dirty ? `Unsaved changes: ${settingsWords(changed)}` : 'Saved'}</span>
          ${dirty && html`<${Button} size="sm" variant="ghost" onClick=${() => { setForm(settings.form); setErrors({}); }} disabled=${busy}>Discard changes<//>`}
          ${dirty && html`<${Button} type="submit" size="sm" variant="accent" icon="check" loading=${busy}>Save settings<//>`}
        `}
      >
        <div class="mcsh-staff-ref__switches">
          <${Toggle} checked=${form.enabled} onChange=${(v) => edit('enabled', v)} label="Referral program"
            description="While it is on, customers get a code and a link, and referrals start and pay." />
        </div>
        <div class="mcsh-staff-ref__grid">
          ${amount('reward_amount', `Paid to the customer who shared the code, ${range('reward_amount')}.`)}
          ${amount('referee_reward_amount', `Paid to the customer who used it. 0 pays none.`)}
          ${amount('threshold_amount', `The first paid invoice must reach this, without tax.`)}
          ${whole('hold_days', `Days a referral waits before it is paid, ${range('hold_days')}.`)}
          ${whole('monthly_cap', `Most referrals one customer is paid for in 30 days, ${range('monthly_cap')}.`)}
        </div>
        <div class="mcsh-staff-ref__switches">
          <${Toggle} checked=${form.block_paid_ads} onChange=${(v) => edit('block_paid_ads', v)} label="Block paid ad orders"
            description="Refuse a referral whose order came from paid search, paid social or display ads." />
        </div>
      <//>
    </form>
  `;
}

/** The customer of a new partner code: type an email or a name, pick a match, or leave the typed email for the API to find. */
function CustomerPick({ query, picked, error, onQuery, onPick }) {
  const [needle, setNeedle] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setNeedle(query), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const searching = !picked && needle.trim().length >= 2;
  const found = useLoad(() => (searching ? staffApi.get(`staff/search?q=${encodeURIComponent(needle.trim())}`).catch(() => null) : Promise.resolve(null)), [needle, searching]);
  const customers = searching && Array.isArray(found.data?.customers) ? found.data.customers.slice(0, 5) : [];

  if (picked) {
    return html`
      <${Field} label="Customer" error=${error}>
        <div class="mcsh-staff-picked">
          <${Avatar} text=${picked.email || picked.name} size=${28} />
          <span class="mcsh-staff-who__text">
            <span class="mcsh-staff-who__name">${customerName(picked)}</span>
            <span class="mcsh-staff-who__mail">${picked.email}</span>
          </span>
          <${Button} size="sm" variant="quiet" icon="arrow-right-left" onClick=${() => onPick(null)}>Change<//>
        </div>
      <//>
    `;
  }
  return html`
    <div class="mcsh-staff-ref__customer">
      <${Field} label="Customer" error=${error} hint=${searching && !found.loading && customers.length === 0 ? 'Nobody matches yet. The code needs a customer of this brand.' : 'Search by email or name.'}>
        <${TextInput} name="customer" type="search" value=${query} maxlength=${254} placeholder="pat@example.com" autocomplete="off" spellcheck=${false} onChange=${onQuery} />
      <//>
      ${customers.length > 0 && html`
        <div class="mcsh-staff-choices mcsh-staff-choices--stack" role="radiogroup" aria-label="Matching customers">
          ${customers.map((c) => html`<${ChoiceCard} key=${c.id} on=${false} icon="user" title=${customerName(c)} body=${c.email && c.email !== customerName(c) ? c.email : undefined} onPick=${() => onPick(c)} />`)}
        </div>
      `}
    </div>
  `;
}

/** The commission and the label of a partner code, changed in a dialog. */
function EditCodeModal({ code, onClose, onSaved }) {
  const [commission, setCommission] = useState(bpToPercent(code.commission_bp));
  const [label, setLabel] = useState(code.label);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const bp = percentToBp(commission);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (bp == null) {
      setErrors({ commission: `Commission must be a percent from ${COMMISSION_BP.min / 100} to ${COMMISSION_BP.max / 100}, with at most 2 decimals.` });
      return;
    }
    const patch = {};
    if (bp !== code.commission_bp) patch.commission_bp = bp;
    if (label.trim() !== code.label) patch.label = label.trim();
    if (!Object.keys(patch).length) {
      onClose();
      return;
    }
    setBusy(true);
    try {
      await staffApi.patch(`${PATH}/codes/${code.id}`, patch);
      showToast(`Partner code ${code.code} updated`, 'success');
      onSaved();
    } catch (err) {
      const field = partnerFieldOf(err);
      if (field) setErrors({ [field]: describe(err) });
      else showToast(`Could not update ${code.code} · ${describe(err)}`, 'error');
      setBusy(false);
    }
  };

  return html`
    <${StaffModal} title=${`Change ${code.code}`} subtitle="The code itself never changes." icon="gift" size="sm" busy=${busy} onClose=${onClose}
      footer=${html`
        <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} variant="accent" type="submit" form="edit-partner-code" loading=${busy}>Save changes<//>
      `}>
      <form id="edit-partner-code" class="mcsh-staff-ref__edit" noValidate onSubmit=${submit}>
        <${Field} label="Commission" error=${errors.commission} hint="A percent of the referred customer's first invoice, without tax.">
          <${TextInput} mono data-autofocus="true" inputmode="decimal" value=${commission} maxlength=${6} autocomplete="off" onChange=${(v) => { setCommission(v); setErrors({}); }} />
        <//>
        <${Field} label="Label" optional error=${errors.label} hint="A note for your team, such as the partner's name.">
          <${TextInput} value=${label} maxlength=${120} autocomplete="off" onChange=${(v) => { setLabel(v); setErrors({}); }} />
        <//>
      </form>
    <//>
  `;
}

/** Partner codes: the form that makes one, and the table of every partner code. */
function PartnersPanel({ codes, loading, offset, onPage, onChanged }) {
  const [form, setForm] = useState(blankPartner);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState('');
  const [editing, setEditing] = useState(null);
  const root = useRef(null);
  const alive = useRef(true);
  const { confirm, modal } = useStaffConfirm();
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const edit = (patch) => {
    setForm((now) => ({ ...now, ...patch }));
    setErrors({});
    setFormError('');
  };
  const focusProblem = () => requestAnimationFrame(() => root.current?.querySelector('[aria-invalid="true"]')?.focus());

  const create = async (e) => {
    e.preventDefault();
    if (busy) return;
    const mine = partnerProblems(form);
    setErrors(mine);
    setFormError('');
    if (Object.keys(mine).length) {
      focusProblem();
      return;
    }
    setBusy('create');
    try {
      const made = await staffApi.post(`${PATH}/codes`, partnerBody(form));
      const code = typeof made?.code === 'string' ? made.code : form.code.trim();
      showToast(`Partner code ${code} made for ${form.customer ? customerName(form.customer) : form.query.trim()}`, 'success');
      setForm(blankPartner());
      onChanged(true);
    } catch (err) {
      const field = partnerFieldOf(err);
      if (field) {
        setErrors({ [field]: describe(err) });
        focusProblem();
      } else if (err?.status === 409 || err?.status === 422) {
        setFormError(describe(err));
      } else {
        showToast(`Could not make the partner code · ${describe(err)}`, 'error');
      }
    } finally {
      if (alive.current) setBusy('');
    }
  };

  const toggle = async (code) => {
    if (code.active) {
      const yes = await confirm({
        title: `Stop ${code.code}?`,
        body: html`<p>The code starts no new referrals. Referrals it already started still pay.</p>`,
        confirmLabel: 'Stop code',
        icon: 'pause',
      });
      if (!yes) return;
    }
    setBusy(`toggle:${code.id}`);
    try {
      await staffApi.patch(`${PATH}/codes/${code.id}`, { active: !code.active });
      showToast(`Partner code ${code.code} ${code.active ? 'stopped' : 'started again'}`, 'success');
      onChanged(false);
    } catch (err) {
      showToast(`Could not ${code.active ? 'stop' : 'restart'} ${code.code} · ${describe(err)}`, 'error');
    } finally {
      if (alive.current) setBusy('');
    }
  };

  const columns = [
    {
      key: 'code', label: 'Code', fill: true,
      render: (c) => html`<${CopyText} value=${c.code} label=${`Copy ${c.code}`} /><${RowSub}>${c.label || 'No label'}<//>`,
    },
    { key: 'owner', label: 'Owner', render: (c) => html`<${CustomerLink} customer=${c.customer} compact />` },
    { key: 'commission', label: 'Commission', align: 'num', render: (c) => commissionText(c.commission_bp) },
    {
      key: 'referrals', label: 'Referrals', hideBelow: 'md',
      render: (c) => {
        const stats = codeStats(c);
        return html`<span>${stats.main}</span>${stats.note && html`<${RowSub}>${stats.note}<//>`}`;
      },
    },
    {
      key: 'status', label: 'Status',
      render: (c) => html`<${StatusPill} status=${c.active ? 'active' : 'stopped'} label=${c.active ? 'Active' : 'Stopped'} size="sm" />`,
    },
  ];
  const rowMenu = (c) => [
    { label: 'Change commission or label…', icon: 'pencil', onClick: () => setEditing(c), disabled: Boolean(busy) },
    c.active
      ? { label: 'Stop code…', icon: 'pause', onClick: () => toggle(c), disabled: Boolean(busy) }
      : { label: 'Start code again', icon: 'play', onClick: () => toggle(c), disabled: Boolean(busy) },
  ];

  return html`
    <${Panel} id="partner-codes" icon="users" title="Partner codes" flush
      subtitle="Pays its owner a share of the first invoice of each customer it brings.">
      <form ref=${root} class="mcsh-staff-ref__partner" noValidate onSubmit=${create}>
        <div class="mcsh-staff-ref__partner-grid">
          <${CustomerPick} query=${form.query} picked=${form.customer} error=${errors.customer}
            onQuery=${(v) => edit({ query: v })} onPick=${(c) => edit({ customer: c, query: c ? c.email || '' : '' })} />
          <${Field} label="Code" optional error=${errors.code} hint="3 to 40 letters, digits, hyphens or underscores. Empty makes an 8 character code.">
            <${TextInput} mono name="code" value=${form.code} maxlength=${40} placeholder="PAT-LAUNCH" autocomplete="off" spellcheck=${false} onChange=${(v) => edit({ code: v })} />
          <//>
          <${Field} label="Commission" error=${errors.commission} hint="Percent of the first invoice, without tax.">
            <${TextInput} mono name="commission" inputmode="decimal" value=${form.commission} maxlength=${6} placeholder="12.5" autocomplete="off" onChange=${(v) => edit({ commission: v })} />
          <//>
          <${Field} label="Label" optional error=${errors.label} hint="A note for your team, such as the partner's name.">
            <${TextInput} name="label" value=${form.label} maxlength=${120} placeholder="Pat, launch week" autocomplete="off" onChange=${(v) => edit({ label: v })} />
          <//>
        </div>
        ${formError && html`<${Callout} tone="danger" compact>${formError}<//>`}
        <div class="mcsh-staff-ref__form-foot">
          <${Button} type="submit" size="sm" variant="accent" icon="plus" loading=${busy === 'create'}>Create partner code<//>
        </div>
      </form>
      <${DataTable} rows=${codes.codes} rowKey=${(c) => c.id} columns=${columns} stack=${true} loading=${loading} rowMenu=${rowMenu} menuLabel=${(c) => `Actions for ${c.code}`}
        emptyIcon="users" emptyTitle="No partner codes yet" emptyBody="Make a code for a streamer, a newsletter author or a community owner who already has an account on your storefront."
        pagination=${codes.count > CODE_PAGE ? { offset, limit: CODE_PAGE, total: codes.count, onPageChange: onPage } : undefined} />
      ${editing && html`<${EditCodeModal} code=${editing} onClose=${() => setEditing(null)} onSaved=${() => { setEditing(null); onChanged(false); }} />`}
      ${modal}
    <//>
  `;
}

export function ReferralsTab({ me }) {
  if (me && !can(me, 'admin')) return html`<${Refused} kind="forbidden" />`;
  return html`<${ReferralsBoard} me=${me} />`;
}

function ReferralsBoard({ me }) {
  const defaults = useRef({ status: '', q: '', offset: 0 }).current;
  const { filters, update } = useUrlFilters(defaults);
  const [codeOffset, setCodeOffset] = useState(0);
  const [fresh, setFresh] = useState(null);
  const listQs = referralsQuery(filters);

  const settingsLoad = useLoad(() => guarded(`${PATH}/settings`), []);
  const list = useLoad(() => guarded(`${PATH}?${listQs}`), [listQs]);
  const codesLoad = useLoad(() => guarded(`${PATH}/codes?kind=partner&limit=${CODE_PAGE}&offset=${codeOffset}`), [codeOffset]);
  const { confirm, modal } = useStaffConfirm();
  const [busy, setBusy] = useState('');
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => { setFresh(null); }, [settingsLoad.data]);
  const read = useMemo(() => (settingsLoad.data && !settingsLoad.data.refused ? readSettings(settingsLoad.data) : null), [settingsLoad.data]);

  const refused = settingsLoad.data?.refused || list.data?.refused || codesLoad.data?.refused || '';
  if (refused) return html`<${Refused} kind=${refused} />`;

  const settings = fresh || read;
  const listing = readReferrals(list.data);
  const totals = listing.totals;
  const codes = readCodes(codesLoad.data);
  const open = (word) => `/staff/marketing?tab=referrals&status=${word}`;
  const knownTotals = REFERRAL_STATUSES.every((word) => totals[word] != null);
  const filtered = Boolean(filters.status) || Boolean(filters.q);
  const statusOptions = STATUS_FILTERS.map((s) => ({
    ...s, count: !list.data ? null : s.value ? totals[s.value] ?? null : knownTotals ? REFERRAL_STATUSES.reduce((sum, word) => sum + totals[word], 0) : null,
  }));
  const reloadReferrals = () => { list.reload(); settingsLoad.reload(); };

  const voidIt = async (row) => {
    const who = row.referee.name || row.referee.email || `referral #${row.id}`;
    const reason = await confirm({
      title: 'Void this referral?',
      body: html`<p>${who} was referred by ${row.referrer.name || row.referrer.email}. Nobody is paid for it, and it is never started again. Money already paid is not taken back.</p>`,
      confirmLabel: 'Void referral',
      danger: true,
      icon: 'ban',
      reason: { label: 'Reason', placeholder: 'Same household', hint: 'Kept with the referral. 120 characters at most.', max: 120 },
    });
    if (!reason) return;
    setBusy(`void:${row.id}`);
    try {
      await staffApi.post(`${PATH}/${row.id}/void`, { reason });
      showToast(`Referral for ${who} voided`, 'success');
    } catch (err) {
      showToast(`Could not void the referral for ${who} · ${describe(err)}`, 'error');
    } finally {
      if (alive.current) setBusy('');
      reloadReferrals();
    }
  };

  const columns = [
    { key: 'referrer', label: 'Referrer', fill: true, render: (r) => html`<${CustomerLink} customer=${r.referrer} compact />` },
    { key: 'referee', label: 'Referred customer', render: (r) => html`<${CustomerLink} customer=${r.referee} compact />` },
    {
      key: 'code', label: 'Code', hideBelow: 'md',
      render: (r) => html`<${CopyText} value=${r.code.code} label=${`Copy ${r.code.code}`} /><${RowSub}>${r.code.kind === 'partner' ? 'Partner code' : 'Customer code'}<//>`,
    },
    {
      key: 'status', label: 'Status',
      render: (r) => {
        const pill = referralPill(r.status);
        return html`<${StatusPill} status=${pill.status} label=${pill.label} size="sm" /><${RowSub} class="mcsh-staff-ref__note" title=${referralNote(r)}>${referralNote(r)}<//>`;
      },
    },
    {
      key: 'invoice', label: 'Invoice', hideBelow: 'lg', interactive: true,
      render: (r) => {
        if (!r.invoice?.number) return html`<span class="mcsh-quiet">—</span>`;
        const href = invoiceHref(me, r.invoice.id);
        return href ? html`<${Link} href=${href} class="mcsh-staff-link mcsh-staff-ref__invoice">${r.invoice.number}<//>` : html`<span class="mcsh-staff-ref__invoice">${r.invoice.number}</span>`;
      },
    },
    {
      key: 'reward', label: 'Reward', align: 'num',
      render: (r) => {
        const reward = rewardText(r);
        return html`<span>${reward.main}</span>${reward.welcome && html`<${RowSub}>${reward.welcome}<//>`}`;
      },
    },
  ];
  const rowMenu = (r) => (canVoid(r) ? [{ label: 'Void referral…', icon: 'ban', danger: true, onClick: () => voidIt(r), disabled: Boolean(busy) }] : []);

  const ready = (Boolean(settingsLoad.data) && Boolean(list.data) && Boolean(codesLoad.data))
    || Boolean(settingsLoad.error) || Boolean(list.error) || Boolean(codesLoad.error);

  return html`
    <div class="mcsh-staff-ref">
      <${StaffGate} ready=${ready} wait=${html`<${StaffWait} tiles=${6} rows=${6} height="4rem" toolbar=${false} />`}>
        ${settings && !settings.form.enabled && html`
          <${Callout} tone="warn" icon="gift" title="The referral program is off">
            Nothing starts, pays or gets a code until you turn it on. Use the switch in the settings below.
          <//>
        `}
        <${StatStrip} cols=${6}>
          <${Stat} icon="clock" label="Pending" value=${num(totals.pending)} sub="Waiting for payment" quiet=${totals.pending === 0} loading=${!list.data} href=${open('pending')} active=${filters.status === 'pending'} />
          <${Stat} icon="shield-check" label="Qualified" value=${num(totals.qualified)} sub="Waiting out the hold" tone="info" quiet=${totals.qualified === 0} loading=${!list.data} href=${open('qualified')} active=${filters.status === 'qualified'} />
          <${Stat} icon="check-circle" label="Credited" value=${num(totals.credited)} sub="Paid to wallets" quiet=${totals.credited === 0} loading=${!list.data} href=${open('credited')} active=${filters.status === 'credited'} />
          <${Stat} icon="ban" label="Void" value=${num(totals.void)} sub="Refused or voided" quiet=${totals.void === 0} loading=${!list.data} href=${open('void')} active=${filters.status === 'void'} />
          <${Stat} icon="wallet" label="Owed" value=${walletText(totals.owed_amount, totals.currency)} sub="Pending and qualified" loading=${!list.data} />
          <${Stat} icon="banknote" label="Paid out" value=${walletText(totals.credited_amount, totals.currency)} sub="Credited referrals" tone="accent" loading=${!list.data} />
        <//>

        ${settingsLoad.error && !settings && html`<${LoadError} message=${settingsLoad.error} onRetry=${settingsLoad.reload} />`}
        ${settings && html`<${SettingsCard} settings=${settings} onSaved=${(next) => { setFresh(next); settingsLoad.reload(); }} />`}

        ${list.error && !list.data && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
        <${Panel} icon="gift" title="Referrals" subtitle="Each referred customer, newest first." flush>
          <${Toolbar} count=${list.data ? listing.count : undefined} countLabel=${listing.count === 1 ? 'referral' : 'referrals'}>
            <${SearchField} maxlength=${120} value=${filters.q} onChange=${(t) => update({ q: t })} debounce=${300} size="sm" placeholder="Either customer's email" ariaLabel="Search referrals" />
            <${Segmented} ariaLabel="Referral status" value=${REFERRAL_STATUSES.includes(filters.status) ? filters.status : ''} options=${statusOptions} onChange=${(v) => update({ status: v })} />
          <//>
          <${DataTable} rows=${listing.referrals} rowKey=${(r) => r.id} columns=${columns} stack=${true} loading=${list.loading} rowMenu=${rowMenu} menuLabel=${(r) => `Actions for the referral of ${r.referee.name || r.referee.email}`}
            emptyIcon="gift" emptyTitle=${filtered ? 'No referrals match these filters' : 'No referrals yet'}
            emptyBody=${filtered ? 'Change the search or the status to see more.' : 'A referral starts when a customer pays a first invoice with a code. Turn the program on and customers find their code in their account.'}
            emptyAction=${filtered ? html`<${Button} size="sm" variant="outline" onClick=${() => update({ status: '', q: '' })}>Clear filters<//>` : undefined}
            pagination=${listing.count > REFERRAL_PAGE ? { offset: filters.offset, limit: REFERRAL_PAGE, total: listing.count, onPageChange: (offset) => update({ offset }) } : undefined} />
        <//>

        ${codesLoad.error && !codesLoad.data && html`<${LoadError} message=${codesLoad.error} onRetry=${codesLoad.reload} />`}
        <${PartnersPanel} codes=${codes} loading=${codesLoad.loading} offset=${codeOffset} onPage=${setCodeOffset}
          onChanged=${(first) => { if (first && codeOffset !== 0) setCodeOffset(0); else codesLoad.reload(); }} />
      <//>
      ${modal}
    </div>
  `;
}
