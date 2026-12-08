/**
 * What the Marketing page's Campaigns and Referrals tabs decide without
 * drawing: the campaign form and what it sends, the answers of the campaign and
 * referral routes read defensively, the referral program's form, a partner
 * code's commission as a percent, and the words for a referral's state.
 *
 * Pure functions with no DOM, so node can test them
 * (`tests/js/staff-marketing-campaigns.test.mjs` and
 * `tests/js/staff-marketing-referrals.test.mjs`). Both staff consoles carry this
 * file as a byte-identical copy. A reader answers a missing list with an empty
 * list and a missing figure with `null`, which the formatters write as the
 * console's absent value, because the API may be older than the page.
 */
import { dateOnly, humanize, money, num } from './staff-format.js';
import { percentBp } from './staff-acquisition.js';
import { insightPeriod, queryString } from './staff-billing.js';

const DASH = '\u2014';

const record = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const rows = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : []);
const text = (v) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const trimmed = (v) => text(v).trim();
const count = (v) => (v == null || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v)) ? null : Number(v));

/** 403 and 404 on a read are two states of a tab, not errors: a role the API refuses, and a server that has no such route. */
export function refusalOf(err) {
  if (err?.status === 403) return 'forbidden';
  if (err?.status === 404) return 'missing';
  return '';
}

/** A three letter currency code from the address, upper case, or ''. */
export function cleanCurrency(raw) {
  const code = trimmed(raw);
  return /^[A-Za-z]{3}$/.test(code) ? code.toUpperCase() : '';
}

// --- the campaign form ---------------------------------------------------------------------------------

/** The longest each field takes, as the API's columns do. A coupon code is at most 40 characters. */
export const CAMPAIGN_MAX = {
  name: 120, base_path: 400, utm_source: 80, utm_medium: 80, utm_campaign: 120, utm_term: 120, utm_content: 120, coupon_code: 40, notes: 500,
};
export const CAMPAIGN_KEYS = Object.keys(CAMPAIGN_MAX);
export const CAMPAIGN_REQUIRED = ['name', 'utm_source', 'utm_medium', 'utm_campaign'];
export const MAX_CAMPAIGNS = 500;
export const CAMPAIGN_PAGE = 25;

/** The words the API's own sentences use for each field. */
const FIELD_WORDS = {
  name: 'name', base_path: 'landing page', utm_source: 'source', utm_medium: 'medium', utm_campaign: 'campaign', utm_term: 'term',
  utm_content: 'content', coupon_code: 'coupon', notes: 'notes',
};
const REQUIRED_WORDS = { utm_source: 'source', utm_medium: 'medium', utm_campaign: 'campaign word' };

export const blankCampaign = () => ({
  name: '', base_path: '/', utm_source: '', utm_medium: '', utm_campaign: '', utm_term: '', utm_content: '', coupon_code: '', notes: '',
});

/** The form of a saved campaign: every field text, a missing one empty. */
export function campaignForm(campaign) {
  const saved = record(campaign);
  const form = blankCampaign();
  for (const key of CAMPAIGN_KEYS) form[key] = text(saved[key]);
  if (!form.base_path) form.base_path = blankCampaign().base_path;
  return form;
}

/** Whether nothing was typed: a form that is still the blank one asks the API nothing. */
export function isBlankForm(form) {
  const blank = blankCampaign();
  return CAMPAIGN_KEYS.every((key) => trimmed(form?.[key]) === trimmed(blank[key]));
}

/**
 * The body of a preview: every field as typed. The name is left out unless it was typed and, for a campaign being
 * changed, differs from its own name in capitals, because the preview checks a name against every saved campaign
 * and would call a campaign's own name taken. A name never changes the link.
 */
export function previewBody(form, saved = null) {
  const body = {};
  for (const key of CAMPAIGN_KEYS) {
    if (key === 'name') {
      const name = trimmed(form?.name);
      const own = saved && name.toLowerCase() === trimmed(saved.name).toLowerCase();
      if (name && !own) body.name = name;
    } else body[key] = text(form?.[key]);
  }
  return body;
}

/** The body of a save: the four required fields and the landing page, and each optional field that holds something. */
export function createBody(form) {
  const body = {};
  for (const key of CAMPAIGN_KEYS) {
    const value = trimmed(form?.[key]);
    if (value || CAMPAIGN_REQUIRED.includes(key) || key === 'base_path') body[key] = value;
  }
  return body;
}

/** What differs between the form and the saved campaign, as a body for a change. An emptied optional field is sent as '' and clears it. */
export function campaignChanges(form, saved) {
  const was = campaignForm(saved);
  const body = {};
  for (const key of CAMPAIGN_KEYS) if (trimmed(form?.[key]) !== trimmed(was[key])) body[key] = trimmed(form?.[key]);
  return body;
}

/** "name, coupon": the fields a save would change, as a person says them. */
export function changeWords(changes) {
  return Object.keys(changes || {}).map((key) => FIELD_WORDS[key] || humanize(key).toLowerCase()).join(', ');
}

/** What is wrong before anything is sent, with the API's own sentences, so a first click shows every missing field at once. */
export function localCampaignProblems(form) {
  const out = {};
  if (!trimmed(form?.name)) out.name = 'Enter a name for the campaign.';
  for (const key of Object.keys(REQUIRED_WORDS)) if (!trimmed(form?.[key])) out[key] = `Enter the ${REQUIRED_WORDS[key]}.`;
  if (!trimmed(form?.base_path)) out.base_path = 'Enter the page the link opens, such as /pricing.';
  return out;
}

/** A preview's `problems` as a map from field to its first sentence. Anything that is not `{field, detail}` is left out. */
export function problemMap(problems) {
  const out = {};
  for (const p of rows(problems)) {
    const field = text(p.field);
    const detail = trimmed(p.detail);
    if (field && detail && !(field in out)) out[field] = detail;
  }
  return out;
}

/** The form field a refusal belongs to (`422 {detail, field}`, `409` with `field: name`), or null for a refusal about the whole form. */
export function campaignFieldOf(err) {
  const field = err?.field;
  return typeof field === 'string' && CAMPAIGN_KEYS.includes(field) ? field : null;
}

/** What a preview says: the link, or why there is none yet. */
export function linkState({ url, problems, touched, pristine, failed }) {
  if (failed) return { kind: 'failed', note: 'Could not check the link. Change a field to try again.' };
  if (url) return { kind: 'ready', note: '' };
  if (pristine) return { kind: 'idle', note: 'Fill in the source, medium and campaign to see the link.' };
  const names = Object.keys(problems || {}).filter((key) => touched?.has?.(key));
  if (names.length) return { kind: 'problem', note: 'Fix the fields marked above to see the link.' };
  return { kind: 'idle', note: 'Fill in the source, medium and campaign to see the link.' };
}

// --- the coupon pick -----------------------------------------------------------------------------------

/** "SPRING20 · 20% off", "DISCORD5 · $5.00 off": a coupon as the pick list shows it. */
export function couponLabel(coupon) {
  const c = record(coupon);
  const code = trimmed(c.code);
  if (!code) return '';
  const value = count(c.value);
  if (value == null) return code;
  const off = c.kind === 'fixed' ? `${money(value, trimmed(c.currency) || 'USD')} off` : `${num(value)}% off`;
  return `${code} \u00b7 ${off}`;
}

/** The options of the coupon pick: no coupon, each coupon, and a saved campaign's own code when the list no longer holds it. */
export function couponOptions(answer, current = '') {
  const coupons = rows(record(answer).coupons).filter((c) => trimmed(c.code));
  const options = [{ value: '', label: 'No coupon' }, ...coupons.map((c) => ({ value: trimmed(c.code), label: couponLabel(c) }))];
  const have = trimmed(current);
  if (have && !options.some((o) => o.value.toLowerCase() === have.toLowerCase())) options.push({ value: have, label: `${have} \u00b7 not in your coupons` });
  return options;
}

// --- reading the campaign answers ----------------------------------------------------------------------

function readCampaign(c) {
  const out = { id: count(c.id), archived: Boolean(c.archived), url: trimmed(c.url), created_at: c.created_at ?? null };
  for (const key of CAMPAIGN_KEYS) out[key] = text(c[key]);
  return out;
}

/** What a saved campaign is called on screen: its name, or its number when an answer has none. */
export const campaignTitle = (c) => trimmed(c?.name) || (count(c?.id) != null ? `Campaign #${count(c.id)}` : DASH);

/** `GET campaigns`: the page of campaigns, how many match, and the most a brand keeps. A row without an id is left out. */
export function readCampaigns(answer) {
  const a = record(answer);
  const campaigns = rows(a.campaigns).map(readCampaign).filter((c) => c.id != null);
  return {
    campaigns,
    count: count(a.count) ?? campaigns.length,
    limit: count(a.limit) ?? CAMPAIGN_PAGE,
    offset: count(a.offset) ?? 0,
    max: count(a.max_campaigns) ?? MAX_CAMPAIGNS,
  };
}

function figures(r) {
  return {
    visits: count(r.visits), signups: count(r.signups), orders: count(r.orders), new_customers: count(r.new_customers),
    revenue_minor: count(r.revenue_minor), rate: count(r.conversion_rate_bp),
  };
}

/** `GET campaigns/results`: the figures of each saved campaign by id, the words no campaign names, and the currencies of the period. */
export function readResults(answer) {
  const a = record(answer);
  const byId = {};
  for (const r of rows(a.campaigns)) {
    const id = count(r.id);
    if (id != null) byId[id] = figures(r);
  }
  const currencies = [...new Set((Array.isArray(a.currencies) ? a.currencies : []).map(cleanCurrency).filter(Boolean))];
  return {
    from: trimmed(a.from), to: trimmed(a.to), currency: cleanCurrency(a.currency), currencies,
    complete: a.visits_complete !== false,
    byId,
    unmatched: rows(a.unmatched).map((r) => ({ campaign: trimmed(r.campaign), ...figures(r) })).filter((r) => r.campaign),
  };
}

/** The currencies to offer in the switch: those with orders in the period, and the one on screen. One alone needs no switch. */
export function currencyChoices(results, chosen = '') {
  const codes = [...(results?.currencies || [])];
  const shown = cleanCurrency(chosen) || results?.currency || '';
  if (shown && !codes.includes(shown)) codes.push(shown);
  return codes.length > 1 ? codes : [];
}

/** The query of `campaigns/results` for the page's period: `from`, `to` and the currency when one was picked. */
export function resultsQuery(filters, currency = '', now = new Date()) {
  const { query, capped } = insightPeriod(filters, now);
  return { qs: queryString({ from: query.from, to: query.to, currency: cleanCurrency(currency) }), capped };
}

/** The query of `campaigns` for the page's filters. The pick is `all`, `active` or `archived`; anything else is `all`. */
export function listQuery({ show, find, page }, pageSize = CAMPAIGN_PAGE) {
  const status = ['active', 'archived'].includes(show) ? show : 'all';
  const offset = Math.max(0, ((Number(page) || 1) - 1) * pageSize);
  return queryString({ status, q: trimmed(find).slice(0, 120), limit: pageSize, offset });
}

/** Revenue in the currency's own digits, from minor units: 120418 USD is "$1,204.18"; a figure the answer lacks is the lone dash. */
export function revenueText(minor, currency) {
  const n = count(minor);
  if (n == null) return DASH;
  let digits = 2;
  try {
    digits = new Intl.NumberFormat('en-US', { style: 'currency', currency: cleanCurrency(currency) || 'USD' }).resolvedOptions().maximumFractionDigits;
  } catch { /* an unknown code is read as 2 digits */ }
  return money(n / 10 ** digits, cleanCurrency(currency) || 'USD');
}

/** Basis points as a percent: 342 is "3.42%", 5000 is "50.00%"; no figure is the lone dash. */
export const rateText = (bp) => percentBp(bp, 2);

/** A counted figure; a missing one is the lone dash. */
export const figureText = (n) => (count(n) == null ? DASH : num(n));

/** The form an unmatched campaign word starts: the word is the name and the campaign, and the rest is for a person to fill. */
export function formFromWord(word) {
  const w = trimmed(word);
  return { ...blankCampaign(), name: w.slice(0, CAMPAIGN_MAX.name), utm_campaign: w.slice(0, CAMPAIGN_MAX.utm_campaign) };
}

/** The note over the builder once the brand holds the most campaigns it may keep. */
export function limitNote(total, max = MAX_CAMPAIGNS) {
  const n = count(total);
  return n != null && n >= max ? `This brand keeps at most ${num(max)} campaigns. Delete one before you save another.` : '';
}

// --- referrals -----------------------------------------------------------------------------------------

export const REFERRAL_STATUSES = ['pending', 'qualified', 'credited', 'void'];
export const REFERRAL_PAGE = 25;
export const CODE_PAGE = 10;

const STATUS_LABELS = { pending: 'Pending', qualified: 'Qualified', credited: 'Credited', void: 'Void' };
// The kit's tone table has no referral words, so each status is drawn in the tone of a word it has.
const STATUS_TONES = { pending: 'pending', qualified: 'in_progress', credited: 'paid', void: 'canceled' };

/** The pill of a referral: a status the kit colors, with the referral's own word. */
export function referralPill(status) {
  const word = trimmed(status).toLowerCase();
  return { status: STATUS_TONES[word] || word, label: STATUS_LABELS[word] || humanize(word) || DASH };
}

/** Why a referral is void, as a person reads it. A reason staff typed is shown as typed. */
export const VOID_REASONS = {
  self: 'Same customer',
  same_mailbox: 'Same mailbox',
  same_network: 'Same network',
  same_device: 'Same device',
  paid_ad: 'Paid ad order',
  closed: 'Account closed',
  cap: 'Monthly cap reached',
  refunded: 'Invoice refunded',
  chargeback: 'Chargeback',
  disabled: 'Program off',
  unknown_code: 'Unknown code',
  inactive_code: 'Code stopped',
  not_first_invoice: 'Not the first invoice',
  not_paid_by_gateway: 'Not paid through a gateway',
  below_threshold: 'Below the threshold',
  no_exchange_rate: 'No exchange rate',
  no_reward: 'No reward',
};

export function voidReasonText(reason) {
  const word = trimmed(reason);
  return VOID_REASONS[word] || word || DASH;
}

/** The note under a referral's status: when it pays, when it paid, why it is void. */
export function referralNote(r) {
  const row = record(r);
  if (row.status === 'qualified') return row.hold_until ? `Pays ${dateOnly(row.hold_until)}` : 'Waiting for its hold';
  if (row.status === 'credited') return row.credited_at ? `Paid ${dateOnly(row.credited_at)}` : 'Paid';
  if (row.status === 'void') return voidReasonText(row.void_reason);
  return 'Waiting for the invoice';
}

export const SETTING_KEYS = ['enabled', 'reward_amount', 'referee_reward_amount', 'threshold_amount', 'hold_days', 'monthly_cap', 'block_paid_ads'];
const AMOUNT_KEYS = ['reward_amount', 'referee_reward_amount', 'threshold_amount'];
const WHOLE_KEYS = ['hold_days', 'monthly_cap'];
const SWITCH_KEYS = ['enabled', 'block_paid_ads'];

/** The names the API's refusals use for each setting. */
export const SETTING_LABELS = {
  enabled: 'Referrals', reward_amount: 'Reward amount', referee_reward_amount: 'Welcome credit', threshold_amount: 'Threshold amount',
  hold_days: 'Hold days', monthly_cap: 'Monthly cap', block_paid_ads: 'Block paid ad orders',
};

export const SETTING_LIMITS = {
  reward_amount: { min: 0, max: 1000 }, referee_reward_amount: { min: 0, max: 1000 }, threshold_amount: { min: 0, max: 10000 },
  hold_days: { min: 1, max: 90 }, monthly_cap: { min: 1, max: 500 },
};

const AMOUNT = /^\d{1,6}(\.\d{1,2})?$/;
const WHOLE = /^\d{1,6}$/;

function limitsOf(answer) {
  const given = record(record(answer).limits);
  const out = {};
  for (const [key, fallback] of Object.entries(SETTING_LIMITS)) {
    const low = count(record(given[key]).min);
    const high = count(record(given[key]).max);
    out[key] = { min: low ?? fallback.min, max: high ?? fallback.max };
  }
  return out;
}

/** `GET referrals/settings` as a form (switches are booleans, numbers are text), with the limits and the wallet currency. */
export function readSettings(answer) {
  const a = record(answer);
  const form = {};
  for (const key of SWITCH_KEYS) form[key] = a[key] === true;
  for (const key of [...AMOUNT_KEYS, ...WHOLE_KEYS]) form[key] = trimmed(a[key]);
  return { form, limits: limitsOf(a), currency: cleanCurrency(a.currency) || 'USD' };
}

/** What is wrong with the settings form, by control, in the API's own sentences. */
export function settingsProblems(form, limits = SETTING_LIMITS) {
  const out = {};
  for (const key of AMOUNT_KEYS) {
    const { min, max } = limits[key] || SETTING_LIMITS[key];
    const value = trimmed(form?.[key]);
    const n = Number(value);
    if (!AMOUNT.test(value) || n < min || n > max) out[key] = `${SETTING_LABELS[key]} must be an amount from ${min} to ${max} with at most 2 decimals.`;
  }
  for (const key of WHOLE_KEYS) {
    const { min, max } = limits[key] || SETTING_LIMITS[key];
    const value = trimmed(form?.[key]);
    const n = Number(value);
    if (!WHOLE.test(value) || n < min || n > max) out[key] = `${SETTING_LABELS[key]} must be a whole number from ${min} to ${max}.`;
  }
  return out;
}

function sameNumber(a, b) {
  const x = trimmed(a);
  const y = trimmed(b);
  return x === y || (x !== '' && y !== '' && Number(x) === Number(y));
}

/** The keys of the form that differ from what is saved. A number that reads the same ("5" and "5.00") is not a change. */
export function changedSettings(form, saved) {
  return SETTING_KEYS.filter((key) => (SWITCH_KEYS.includes(key) ? Boolean(form?.[key]) !== Boolean(saved?.[key]) : !sameNumber(form?.[key], saved?.[key])));
}

/** The body of a save: only the settings that changed, amounts as text and counts as numbers. */
export function settingsBody(form, saved) {
  const body = {};
  for (const key of changedSettings(form, saved)) {
    if (SWITCH_KEYS.includes(key)) body[key] = Boolean(form[key]);
    else if (WHOLE_KEYS.includes(key)) body[key] = Number(trimmed(form[key]));
    else body[key] = trimmed(form[key]);
  }
  return body;
}

/** "reward amount, hold days": what a save would change. The switch reads "program". */
export function settingsWords(keys) {
  return (keys || []).map((key) => (key === 'enabled' ? 'program' : (SETTING_LABELS[key] || humanize(key)).toLowerCase())).join(', ');
}

/** The setting a refusal belongs to, or null. */
export function settingFieldOf(err) {
  return typeof err?.field === 'string' && SETTING_KEYS.includes(err.field) ? err.field : null;
}

/** "0 to 1,000": a limit as it reads in a hint. */
export const rangeText = (limit) => `${num(limit?.min)} to ${num(limit?.max)}`;

/** `totals` of the referral list: a count for each status and the two amounts, which are wallet amounts in `currency`. */
export function readTotals(totals) {
  const t = record(totals);
  const out = { currency: cleanCurrency(t.currency) || 'USD', credited_amount: count(t.credited_amount), owed_amount: count(t.owed_amount) };
  for (const word of REFERRAL_STATUSES) out[word] = count(t[word]);
  return out;
}

/** A wallet amount: "5.00" in USD is "$5.00". */
export const walletText = (amount, currency) => money(amount, cleanCurrency(currency) || 'USD');

function party(p) {
  const x = record(p);
  return { id: count(x.id), email: trimmed(x.email), name: trimmed(x.name) };
}

/** `GET referrals`: the page of referrals with their customers, code, invoice and rewards, the match count and the program's totals. */
export function readReferrals(answer) {
  const a = record(answer);
  const referrals = rows(a.referrals).map((r) => ({
    id: count(r.id),
    status: trimmed(r.status).toLowerCase(),
    referrer: party(r.referrer),
    referee: party(r.referee),
    code: { code: trimmed(record(r.code).code), kind: trimmed(record(r.code).kind) },
    invoice: r.invoice && typeof r.invoice === 'object' ? { id: count(r.invoice.id), number: trimmed(r.invoice.number) } : null,
    reward_amount: count(r.reward_amount),
    referee_reward_amount: count(r.referee_reward_amount),
    currency: cleanCurrency(r.currency) || 'USD',
    void_reason: trimmed(r.void_reason),
    qualified_at: r.qualified_at ?? null,
    hold_until: r.hold_until ?? null,
    credited_at: r.credited_at ?? null,
    created_at: r.created_at ?? null,
  })).filter((r) => r.id != null);
  return {
    referrals,
    count: count(a.count) ?? referrals.length,
    limit: count(a.limit) ?? REFERRAL_PAGE,
    offset: count(a.offset) ?? 0,
    totals: readTotals(a.totals),
  };
}

/** The query of `referrals` for the page's filters. An unknown status is every status. */
export function referralsQuery({ status, q, offset }, pageSize = REFERRAL_PAGE) {
  return queryString({
    status: REFERRAL_STATUSES.includes(status) ? status : '', q: trimmed(q).slice(0, 120), limit: pageSize, offset: Math.max(0, Number(offset) || 0),
  });
}

/** A referral can be voided while it is pending or qualified. */
export const canVoid = (r) => r?.status === 'pending' || r?.status === 'qualified';

/** The reward column: what the referrer is paid, and the welcome credit under it when there is one. */
export function rewardText(r) {
  return { main: walletText(r?.reward_amount, r?.currency), welcome: (count(r?.referee_reward_amount) || 0) > 0 ? `+ ${walletText(r.referee_reward_amount, r.currency)} welcome` : '' };
}

// --- partner codes -------------------------------------------------------------------------------------

export const COMMISSION_BP = { min: 1, max: 5000 };
export const CODE_PATTERN = /^[A-Za-z0-9_-]{3,40}$/;

/** A commission typed as a percent ("12.5" or "12.5%") in basis points (1250), or null when it is not 0.01 to 50 with at most 2 decimals. */
export function percentToBp(raw) {
  const value = trimmed(raw).replace(/%$/, '').trim();
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(value)) return null;
  const bp = Math.round(Number(value) * 100);
  return bp >= COMMISSION_BP.min && bp <= COMMISSION_BP.max ? bp : null;
}

/** Basis points as the percent a person types: 1250 is "12.5", 5 is "0.05". */
export function bpToPercent(bp) {
  const n = count(bp);
  return n == null ? '' : String(n / 100);
}

/** A commission for a table cell: 1250 is "12.5%"; a customer's own code has none and reads the lone dash. */
export function commissionText(bp) {
  const n = count(bp);
  return n == null ? DASH : `${bpToPercent(n)}%`;
}

export const blankPartner = () => ({ query: '', customer: null, code: '', commission: '', label: '' });

/** What is wrong with the partner form before it is sent, by control. The API checks the same rules and says who exists. */
export function partnerProblems(form) {
  const out = {};
  if (!form?.customer && !trimmed(form?.query)) out.customer = 'Choose a customer, or type their email address.';
  const code = trimmed(form?.code);
  if (code && !CODE_PATTERN.test(code)) out.code = 'Code must be 3 to 40 letters, digits, hyphens or underscores.';
  if (percentToBp(form?.commission) == null) out.commission = 'Commission must be a percent from 0.01 to 50, with at most 2 decimals.';
  return out;
}

/** The body of a new partner code: the picked customer's id, or the typed email, and the commission in basis points. */
export function partnerBody(form) {
  const body = form?.customer?.id != null ? { customer_id: Number(form.customer.id) } : { email: trimmed(form?.query) };
  const code = trimmed(form?.code);
  const label = trimmed(form?.label);
  if (code) body.code = code;
  body.commission_bp = percentToBp(form?.commission);
  if (label) body.label = label;
  return body;
}

const PARTNER_FIELDS = { customer_id: 'customer', email: 'customer', code: 'code', commission_bp: 'commission', label: 'label' };

/** The control of the partner form a refusal belongs to, or null. */
export function partnerFieldOf(err) {
  return PARTNER_FIELDS[err?.field] || null;
}

/** `GET referrals/codes`: the page of codes with their owner and what each earned, and how many match. */
export function readCodes(answer) {
  const a = record(answer);
  const codes = rows(a.codes).map((c) => {
    const owner = record(c.customer);
    const stats = record(c.referrals);
    return {
      id: count(c.id),
      code: trimmed(c.code),
      kind: trimmed(c.kind),
      customer: count(owner.id) != null ? { id: count(owner.id), email: trimmed(owner.email), name: trimmed(owner.name) } : null,
      commission_bp: count(c.commission_bp),
      label: trimmed(c.label),
      active: c.active !== false,
      referrals: { total: count(stats.total) ?? 0, credited: count(stats.credited) ?? 0, earned: count(stats.earned) ?? 0 },
      created_at: c.created_at ?? null,
    };
  }).filter((c) => c.id != null && c.code);
  return { codes, count: count(a.count) ?? codes.length, limit: count(a.limit) ?? CODE_PAGE, offset: count(a.offset) ?? 0 };
}

/** The two lines of a partner code's referrals cell: how many it started, and how many paid and what they paid the owner. */
export function codeStats(code, currency = 'USD') {
  const s = code?.referrals || {};
  const started = count(s.total) || 0;
  if (!started) return { main: 'No referrals yet', note: '' };
  return { main: `${num(started)} started`, note: `${num(count(s.credited) || 0)} paid \u00b7 ${walletText(s.earned, currency)}` };
}
