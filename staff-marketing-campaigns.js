/**
 * Marketing › Campaigns: build a campaign link, save it, and read what each
 * saved campaign brought in over a period.
 *
 * `POST staff/marketing/campaigns/preview` builds the link while a person
 * types (250 ms after the last key) and names every problem by field.
 * `GET staff/marketing/campaigns` lists the saved campaigns and
 * `GET staff/marketing/campaigns/results` reads their visits, sign-ups, orders
 * and revenue for the period, in one currency at a time, with the campaign
 * words of the period that no saved campaign names. A saved campaign opens in
 * the same card to change (`PATCH`), archive or delete. The coupon pick reads
 * `staff/coupons` and turns into a text box when that read is refused.
 * Billing and above use this tab: a 403 shows the lock, a 404 an older server.
 *
 * The rules about what a field takes, what a save sends and how an answer is
 * read are in `lib/staff-marketing.js`, which node tests.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from './toast.js';
import { can } from '../lib/staff-view.js';
import { periodDefaults, rangeText } from '../lib/staff-period.js';
import { VISITS_PARTIAL_NOTE } from '../lib/staff-acquisition.js';
import {
  CAMPAIGN_MAX, CAMPAIGN_PAGE, MAX_CAMPAIGNS, blankCampaign, campaignChanges, campaignTitle, campaignFieldOf, campaignForm, changeWords, cleanCurrency, couponOptions, createBody,
  currencyChoices, figureText, formFromWord, isBlankForm, limitNote, linkState, listQuery, localCampaignProblems, previewBody, problemMap, rateText, readCampaigns,
  readResults, refusalOf, resultsQuery, revenueText,
} from '../lib/staff-marketing.js';
import {
  Button, Callout, CopyButton, DataTable, EmptyState, Field, LoadError, Menu, Panel, PeriodPicker, PickField, RowSub, RowTitle, SearchField, Segmented, StaffGate, StaffWait, StatusPill,
  CopyText, TextArea, TextInput, Toolbar, describe, useLoad, useStaffConfirm, useUrlFilters,
} from './staff-ui.js';

const html = htm.bind(h);

const PATH = 'staff/marketing/campaigns';

/** A read that a role or an older server refuses answers its refusal, so the tab can say so instead of showing an error. */
const guarded = (path) => staffApi.get(path).catch((err) => {
  const refusal = refusalOf(err);
  if (refusal) return { refused: refusal };
  throw err;
});

const SHOW = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'archived', label: 'Archived' },
];

const IDLE_PREVIEW = { url: '', problems: {}, busy: false, failed: false };

function Refused({ kind }) {
  if (kind === 'forbidden') {
    return html`<${EmptyState} icon="lock" title="Billing or higher" body="Campaign links are for billing, admin and owner members. Ask one of them for what you need." />`;
  }
  return html`<${EmptyState} icon="link" title="Not available on this server" body="This server does not have campaign links yet." />`;
}

/** The text box or pick for the coupon: a pick of the brand's coupons, or free text when the coupon list is not readable. */
function CouponControl({ coupons, value, error, onChange }) {
  const hint = 'Applied at checkout when someone opens the link.';
  if (coupons.failed) {
    return html`
      <${Field} label="Coupon" optional hint=${hint} error=${error}>
        <${TextInput} mono name="coupon_code" value=${value} maxlength=${CAMPAIGN_MAX.coupon_code} placeholder="SPRING20" autocomplete="off" spellcheck=${false} onChange=${onChange} />
      <//>
    `;
  }
  return html`
    <${PickField} label="Coupon" optional hint=${hint} error=${error} value=${value} options=${couponOptions(coupons.data, value)} disabled=${coupons.loading && !coupons.data} onChange=${onChange} />
  `;
}

/** The link as it will be copied, with what it still lacks or what is wrong beside it. */
function LinkBox({ url, busy, note, kind }) {
  return html`
    <div class=${`mcsh-staff-camp__link is-${kind}`} role="group" aria-label="Campaign link" aria-busy=${busy ? 'true' : undefined}>
      <div class="mcsh-staff-camp__link-head">
        <span class="mcsh-staff-camp__link-label">Link</span>
        ${url && html`<${CopyButton} value=${url} label="Copy link" iconOnly=${false} variant="outline" />`}
      </div>
      ${url
        ? html`<p class=${`mcsh-staff-camp__url${busy ? ' is-busy' : ''}`}>${url}</p>`
        : html`<p class="mcsh-staff-camp__link-note">${note}</p>`}
    </div>
  `;
}

/** The builder card: a blank form that saves a new campaign, or a saved campaign being changed. */
function Builder({ root, form, saved, errors, formError, link, coupons, busy, atLimit, onField, onSave, onDiscard, onNew, onArchive, onDelete }) {
  const changes = saved ? campaignChanges(form, saved) : {};
  const dirty = saved ? Object.keys(changes).length > 0 : !isBlankForm(form);
  const words = changeWords(changes);
  const saving = busy === 'save';
  const menu = saved && [
    saved.archived
      ? { label: 'Restore campaign', icon: 'refresh-cw', onClick: () => onArchive(saved), disabled: Boolean(busy) }
      : { label: 'Archive campaign…', icon: 'archive', onClick: () => onArchive(saved), disabled: Boolean(busy) },
    { separator: true },
    { label: 'Delete campaign…', icon: 'trash', danger: true, onClick: () => onDelete(saved), disabled: Boolean(busy) },
  ];
  const submit = (e) => {
    e.preventDefault();
    onSave();
  };
  const text = (key, label, extra = {}) => html`
    <${Field} label=${label} error=${errors[key]} ...${extra.field || {}}>
      <${TextInput} name=${key} value=${form[key]} maxlength=${CAMPAIGN_MAX[key]} autocomplete="off" spellcheck=${false} mono=${Boolean(extra.mono)}
        placeholder=${extra.placeholder} onChange=${(v) => onField(key, v)} />
    <//>
  `;
  return html`
    <form ref=${root} class="mcsh-staff-camp__form" noValidate onSubmit=${submit}>
      <${Panel} id="campaign-builder" icon="link" title=${saved ? 'Edit campaign' : 'Build a campaign link'}
        subtitle=${saved ? campaignTitle(saved) : 'Name the campaign, tag the link and copy it into an email, a post or an ad.'}
        action=${saved && html`
          ${saved.archived && html`<${StatusPill} status="archived" label="Archived" size="sm" />`}
          <${Button} size="sm" variant="ghost" icon="plus" onClick=${onNew} disabled=${Boolean(busy)}>New campaign<//>
          <${Menu} items=${menu} ariaLabel=${`More actions for ${campaignTitle(saved)}`} />
        `}
        footer=${html`
          <span class=${`mcsh-staff-camp__state${dirty ? ' is-dirty' : ''}`}>
            ${saved ? (dirty ? `Unsaved changes: ${words}` : 'Saved') : 'New campaign'}
          </span>
          ${dirty && html`<${Button} size="sm" variant="ghost" onClick=${onDiscard} disabled=${saving}>${saved ? 'Discard changes' : 'Clear the form'}<//>`}
          ${(!saved || dirty) && html`<${Button} type="submit" size="sm" variant="accent" icon="check" loading=${saving} disabled=${(Boolean(busy) && !saving) || (!saved && atLimit)}>${saved ? 'Save changes' : 'Save campaign'}<//>`}
        `}
      >
        ${atLimit && !saved && html`<${Callout} tone="warn" compact>${limitNote(MAX_CAMPAIGNS)}<//>`}
        <div class="mcsh-staff-camp__grid">
          ${text('name', 'Name', { placeholder: 'Summer launch' })}
          ${text('base_path', 'Landing page', { mono: true, placeholder: '/pricing', field: { hint: 'A page on your storefront, such as /pricing.' } })}
          ${text('utm_source', 'Source', { mono: true, placeholder: 'newsletter', field: { hint: 'Where the visit comes from.' } })}
          ${text('utm_medium', 'Medium', { mono: true, placeholder: 'email', field: { hint: 'How the link is sent.' } })}
          ${text('utm_campaign', 'Campaign', { mono: true, placeholder: 'summer-launch', field: { hint: 'The word the reports group by.' } })}
          ${text('utm_term', 'Term', { mono: true, field: { optional: true, hint: 'A keyword or an audience.' } })}
          ${text('utm_content', 'Content', { mono: true, field: { optional: true, hint: 'Tells two links of one campaign apart.' } })}
          <${CouponControl} coupons=${coupons} value=${form.coupon_code} error=${errors.coupon_code} onChange=${(v) => onField('coupon_code', v)} />
          <div class="mcsh-staff-camp__wide">
            <${Field} label="Notes" optional error=${errors.notes} hint="For your team. Customers never see it.">
              <${TextArea} name="notes" rows=${2} value=${form.notes} maxlength=${CAMPAIGN_MAX.notes} onChange=${(v) => onField('notes', v)} />
            <//>
          </div>
        </div>
        <${LinkBox} ...${link} />
        ${formError && html`<${Callout} tone="danger" compact>${formError}<//>`}
      <//>
    </form>
  `;
}

function figureColumns(currency) {
  return [
    { key: 'visits', label: 'Visits', align: 'num', class: 'mcsh-staff-camp__n', render: (row) => figureText(row.figures?.visits) },
    { key: 'signups', label: 'Sign-ups', align: 'num', class: 'mcsh-staff-camp__n', render: (row) => figureText(row.figures?.signups) },
    {
      key: 'orders', label: 'Orders', align: 'num', class: 'mcsh-staff-camp__n is-wide',
      render: (row) => html`<span>${figureText(row.figures?.orders)}</span>${row.figures?.rate != null && row.figures.visits > 0 && html`<${RowSub} title="Orders over visits">${rateText(row.figures.rate)} of visits<//>`}`,
    },
    {
      key: 'revenue', label: 'Revenue', align: 'num', class: 'mcsh-staff-camp__n is-wide',
      render: (row) => html`<span title=${`In ${currency || 'one currency'}`}>${revenueText(row.figures?.revenue_minor, currency)}</span>`,
    },
  ];
}

export function CampaignsTab({ me }) {
  if (me && !can(me, 'billing')) return html`<${Refused} kind="forbidden" />`;
  return html`<${CampaignsBoard} />`;
}

function CampaignsBoard() {
  const defaults = useRef({ show: 'all', find: '', page: 1, range: periodDefaults().range, from: '', to: '', currency: '' }).current;
  const { filters, update } = useUrlFilters(defaults);
  const currencyWord = cleanCurrency(filters.currency);
  const { qs: resultsQs, capped } = resultsQuery(filters, currencyWord);
  const listQs = listQuery(filters);

  const list = useLoad(() => guarded(`${PATH}?${listQs}`), [listQs]);
  const results = useLoad(() => guarded(`${PATH}/results?${resultsQs}`), [resultsQs]);
  const couponLoad = useLoad(() => staffApi.get('staff/coupons?status=all').catch(() => null), []);
  const coupons = { data: couponLoad.data, loading: couponLoad.loading, failed: !couponLoad.loading && !couponLoad.data };

  const [form, setForm] = useState(blankCampaign);
  const [saved, setSaved] = useState(null);
  const [touched, setTouched] = useState(() => new Set());
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [preview, setPreview] = useState(IDLE_PREVIEW);
  const [busy, setBusy] = useState('');
  const root = useRef(null);
  const seq = useRef(0);
  const alive = useRef(true);
  const { confirm, modal } = useStaffConfirm();

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const body = previewBody(form, saved);
  const bodyKey = JSON.stringify(body);
  const needsPreview = saved ? Object.keys(campaignChanges(form, saved)).length > 0 : !isBlankForm(form);
  useEffect(() => {
    seq.current += 1;
    const mine = seq.current;
    if (!needsPreview) {
      setPreview(saved ? { ...IDLE_PREVIEW, url: saved.url } : IDLE_PREVIEW);
      return undefined;
    }
    setPreview((now) => ({ ...now, busy: true }));
    const timer = setTimeout(async () => {
      try {
        const answer = await staffApi.post(`${PATH}/preview`, body);
        if (alive.current && mine === seq.current) {
          setPreview({ url: typeof answer?.url === 'string' ? answer.url : '', problems: problemMap(answer?.problems), busy: false, failed: false });
        }
      } catch {
        if (alive.current && mine === seq.current) setPreview((now) => ({ ...now, busy: false, failed: true }));
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [bodyKey, needsPreview, saved?.id]);

  const focusProblem = () => requestAnimationFrame(() => root.current?.querySelector('[aria-invalid="true"]')?.focus());
  const focusField = (key) => requestAnimationFrame(() => {
    root.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    root.current?.querySelector(`[name="${key}"]`)?.focus({ preventScroll: true });
  });

  const reloadAll = () => { list.reload(); results.reload(); };

  const open = (row, { focus } = {}) => {
    setSaved(row);
    setForm(campaignForm(row));
    setTouched(new Set());
    setSubmitted(false);
    setServerErrors({});
    setFormError('');
    setPreview({ ...IDLE_PREVIEW, url: row.url });
    if (focus) focusField('name');
  };
  const startNew = (next = blankCampaign(), seeded = []) => {
    setSaved(null);
    setForm(next);
    setTouched(new Set(seeded));
    setSubmitted(false);
    setServerErrors({});
    setFormError('');
    setPreview(IDLE_PREVIEW);
  };
  const discard = () => (saved ? open(saved) : startNew());

  const setField = (key, value) => {
    setForm((now) => ({ ...now, [key]: value }));
    setTouched((now) => (now.has(key) ? now : new Set(now).add(key)));
    setServerErrors((now) => (now[key] ? { ...now, [key]: undefined } : now));
    setFormError('');
  };

  const errors = (() => {
    const out = {};
    const local = localCampaignProblems(form);
    for (const key of Object.keys(CAMPAIGN_MAX)) {
      const shown = submitted || touched.has(key);
      const found = serverErrors[key] || (shown ? local[key] || preview.problems[key] : undefined);
      if (found) out[key] = found;
    }
    return out;
  })();

  const save = async () => {
    if (busy) return;
    setSubmitted(true);
    setFormError('');
    const local = localCampaignProblems(form);
    const theirs = preview.busy ? {} : preview.problems;
    if (Object.keys(local).length || Object.keys(theirs).length) {
      focusProblem();
      return;
    }
    setBusy('save');
    try {
      const row = saved
        ? await staffApi.patch(`${PATH}/${saved.id}`, campaignChanges(form, saved))
        : await staffApi.post(PATH, createBody(form));
      const name = typeof row?.name === 'string' && row.name ? row.name : form.name.trim();
      showToast(`Campaign "${name}" ${saved ? 'updated' : 'saved'}`, 'success');
      const [one] = readCampaigns({ campaigns: [row] }).campaigns;
      if (one) open(one);
      reloadAll();
    } catch (err) {
      const field = campaignFieldOf(err);
      if (field) {
        setServerErrors({ [field]: describe(err) });
        focusProblem();
      } else if (err?.status === 409 || err?.status === 422) {
        setFormError(describe(err));
      } else if (err?.status === 404 && saved) {
        showToast(`Could not save "${campaignTitle(saved)}" · ${describe(err)}`, 'error');
        startNew();
        reloadAll();
      } else {
        showToast(`Could not save the campaign · ${describe(err)}`, 'error');
      }
    } finally {
      if (alive.current) setBusy('');
    }
  };

  const archive = async (row) => {
    const restoring = row.archived;
    if (!restoring) {
      const yes = await confirm({
        title: `Archive "${campaignTitle(row)}"?`,
        body: html`<p>It leaves the active list and keeps its link and its results. You can restore it from the Archived view.</p>`,
        confirmLabel: 'Archive campaign',
        icon: 'archive',
      });
      if (!yes) return;
    }
    setBusy(`archive:${row.id}`);
    try {
      const answer = await staffApi.patch(`${PATH}/${row.id}`, { archived: !restoring });
      showToast(`Campaign "${campaignTitle(row)}" ${restoring ? 'restored' : 'archived'}`, 'success');
      const [one] = readCampaigns({ campaigns: [answer] }).campaigns;
      if (one && saved?.id === row.id) open(one);
      reloadAll();
    } catch (err) {
      showToast(`Could not ${restoring ? 'restore' : 'archive'} "${campaignTitle(row)}" · ${describe(err)}`, 'error');
    } finally {
      if (alive.current) setBusy('');
    }
  };

  const remove = async (row) => {
    const yes = await confirm({
      title: `Delete "${campaignTitle(row)}"?`,
      body: html`<p>The saved link goes. The visits and orders that carried <strong>${row.utm_campaign}</strong> stay in your reports, under campaigns that are not saved. Archive the campaign instead to keep its link.</p>`,
      confirmLabel: 'Delete campaign',
      danger: true,
      icon: 'trash',
    });
    if (!yes) return;
    setBusy(`delete:${row.id}`);
    try {
      await staffApi.delete(`${PATH}/${row.id}`);
      showToast(`Campaign "${campaignTitle(row)}" deleted`, 'success');
      if (saved?.id === row.id) startNew();
      reloadAll();
    } catch (err) {
      showToast(`Could not delete "${campaignTitle(row)}" · ${describe(err)}`, 'error');
      reloadAll();
    } finally {
      if (alive.current) setBusy('');
    }
  };

  const saveWord = (row) => {
    startNew(formFromWord(row.campaign), ['name', 'utm_campaign']);
    focusField('utm_source');
  };

  const refused = list.data?.refused || results.data?.refused || '';
  if (refused) return html`<${Refused} kind=${refused} />`;

  const listing = readCampaigns(list.data);
  const read = readResults(results.data);
  const currency = read.currency || currencyWord;
  const codes = currencyChoices(read, currencyWord);
  const rows = listing.campaigns.map((c) => ({ ...c, figures: read.byId[c.id] || null }));
  const atLimit = listing.count >= listing.max && !list.loading;
  const filtered = filters.show !== 'all' || Boolean(filters.find);
  const notes = [
    capped && 'All time shows the last 366 days at most.',
    !read.complete && VISITS_PARTIAL_NOTE,
  ].filter(Boolean).join(' ');
  const period = read.from && read.to ? rangeText(read.from, read.to) : '';
  const link = linkState({ url: preview.url, problems: preview.problems, touched, pristine: !needsPreview, failed: preview.failed });

  const columns = [
    {
      key: 'name', label: 'Campaign', fill: true,
      render: (row) => html`
        <${RowTitle}>${campaignTitle(row)}<//>
        <${RowSub}>${[row.utm_source, row.utm_medium].filter(Boolean).join(' / ') || '—'}<//>
        ${row.archived && html`<${StatusPill} status="archived" label="Archived" size="sm" />`}
      `,
    },
    {
      key: 'link', label: 'Link', interactive: true,
      render: (row) => html`<${CopyText} class="mcsh-staff-camp__copy" value=${row.url} label=${`Copy the link for ${campaignTitle(row)}`} />`,
    },
    { key: 'coupon', label: 'Coupon', hideBelow: 'lg', render: (row) => row.coupon_code || html`<span class="mcsh-quiet">—</span>` },
    ...figureColumns(currency),
  ];

  const rowMenu = (row) => [
    { label: 'Edit', icon: 'pencil', onClick: () => open(row, { focus: true }) },
    row.archived
      ? { label: 'Restore campaign', icon: 'refresh-cw', onClick: () => archive(row), disabled: Boolean(busy) }
      : { label: 'Archive campaign…', icon: 'archive', onClick: () => archive(row), disabled: Boolean(busy) },
    { separator: true },
    { label: 'Delete campaign…', icon: 'trash', danger: true, onClick: () => remove(row), disabled: Boolean(busy) },
  ];

  const word = (value) => html`<${RowTitle}>${value}<//>`;
  const unmatchedColumns = [
    { key: 'campaign', label: 'Campaign word', fill: true, render: (row) => word(row.campaign) },
    ...figureColumns(currency).map((c) => ({ ...c, render: (row) => c.render({ figures: row }) })),
    {
      key: 'save', label: '', interactive: true, shrink: true, srLabel: 'Save as campaign',
      render: (row) => html`<${Button} size="sm" variant="outline" icon="plus" aria-label=${`Save as campaign: ${row.campaign}`} onClick=${() => saveWord(row)}>Save as campaign<//>`,
    },
  ];

  return html`
    <div class="mcsh-staff-camp">
      <${Builder} root=${root} form=${form} saved=${saved} errors=${errors} formError=${formError} coupons=${coupons} busy=${busy} atLimit=${atLimit}
        link=${{ url: preview.url, busy: preview.busy, ...link }}
        onField=${setField} onSave=${save} onDiscard=${discard} onNew=${() => startNew()} onArchive=${archive} onDelete=${remove} />

      ${list.error && !list.data && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
      ${results.error && !results.data && html`<${LoadError} message=${results.error} onRetry=${results.reload} />`}
      <${StaffGate} ready=${(Boolean(list.data) && Boolean(results.data)) || Boolean(list.error) || Boolean(results.error)}
        wait=${html`<${StaffWait} tiles=${0} rows=${6} height="4rem" />`}>
        <${Panel} icon="trending-up" title="Saved campaigns" subtitle=${period ? `Results for ${period}${currency ? `, orders and revenue in ${currency}` : ''}` : 'Results for the period you pick'} flush
          action=${codes.length > 0 && html`<${Segmented} ariaLabel="Currency" value=${currency} options=${codes.map((c) => ({ value: c, label: c }))} onChange=${(v) => update({ currency: v })} />`}>
          <${Toolbar} count=${list.data ? listing.count : undefined} countLabel=${listing.count === 1 ? 'campaign' : 'campaigns'}>
            <${SearchField} maxlength=${120} value=${filters.find} onChange=${(t) => update({ find: t })} debounce=${300} size="sm" placeholder="Name or campaign word" ariaLabel="Search campaigns" />
            <${Segmented} ariaLabel="Show campaigns" value=${SHOW.some((s) => s.value === filters.show) ? filters.show : 'all'} options=${SHOW} onChange=${(v) => update({ show: v })} />
            <div class="mcsh-staff-toolbar__picks">
              <${PeriodPicker} value=${filters} onChange=${(patch) => update(patch)} allowCompare=${false} ariaLabel="Period" />
            </div>
          <//>
          <${DataTable} rows=${rows} rowKey=${(row) => row.id} columns=${columns} stack=${true} loading=${list.loading} onRow=${(row) => open(row, { focus: true })}
            rowClass=${(row) => (saved?.id === row.id ? 'is-open' : '')} rowMenu=${rowMenu} menuLabel=${(row) => `Actions for ${campaignTitle(row)}`}
            emptyIcon="link" emptyTitle=${filtered ? 'No campaigns match these filters' : 'No campaigns yet'}
            emptyBody=${filtered ? 'Change the search or the view to see more.' : 'Build a link above and save it. Its visits, sign-ups and orders show here once people use it.'}
            emptyAction=${filtered ? html`<${Button} size="sm" variant="outline" onClick=${() => update({ show: 'all', find: '' })}>Clear filters<//>` : undefined}
            footer=${notes || undefined}
            pagination=${listing.count > CAMPAIGN_PAGE ? { offset: (filters.page - 1) * CAMPAIGN_PAGE, limit: CAMPAIGN_PAGE, total: listing.count, onPageChange: (offset) => update({ page: Math.floor(offset / CAMPAIGN_PAGE) + 1 }) } : undefined} />
        <//>

        <${Panel} icon="search" title="Campaigns in your reports that are not saved" subtitle="Campaign words that visits and orders carry and no saved campaign names." flush>
          <${DataTable} rows=${read.unmatched} rowKey=${(row) => row.campaign} columns=${unmatchedColumns} stack=${true} loading=${results.loading}
            emptyIcon="check" emptyTitle="Every campaign in your reports is saved" emptyBody="A campaign word with visits or orders and no saved campaign shows here." />
        <//>
      <//>
      ${modal}
    </div>
  `;
}
