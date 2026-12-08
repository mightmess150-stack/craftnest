/**
 * What the account's pages read, named once (MineSMP's DESIGN.md, section 10,
 * "Smooth to use", rules 3 and 4).
 *
 * Each read is a `{ key, load }` pair for `useResource` (`lib/panel-resource.js`).
 * Pages that read the same thing use the same pair, so the header, the
 * dashboard, the invoices and the profile ask for `auth/me` once, and a page
 * that was open before draws its last answer at once and asks again in the
 * background. A page that changes something puts the change in with `setData`
 * or marks the key stale with `markStale`.
 *
 * `warmPath` is rule 4: a link that is pointed at asks for what its page will
 * read, so the page is ready before it is opened.
 */
import { api } from '../api.js';
import { isImpersonated } from '../auth.js';
import { isStaffLoggedIn } from '../staff-auth.js';
import { warm } from './panel-resource.js';
import { asList } from './account.js';
import { isCommunityBrandingPending, loadBranding } from './branding.js';
import { identifyCustomer } from './tag-items.js';

/**
 * The signed-in customer: the header's name, the dashboard's greeting, the profile.
 * Every read of the customer goes through here, so this is where the tags learn
 * who it is. A support session is someone else's account, and a browser with a
 * staff session holds a staff member's own, so neither is reported.
 */
export const ME = {
  key: 'account:me',
  load: () => api.get('auth/me').then((me) => {
    if (!isImpersonated() && !isStaffLoggedIn()) identifyCustomer(me);
    return me;
  }),
};

/**
 * The member's own forum profile and its community numbers: the dashboard's
 * profile card. Asking creates the profile on first use, as every forum page
 * does, so a signed-in customer always has one to link to. When the branding
 * has answered and the forum is off, nothing is asked and the answer is
 * `{ profile: null }`, which the card shows as having no profile. An answer
 * that has not come yet or failed is not "off": the profile is asked for.
 */
export const FORUM_PROFILE = {
  key: 'account:forum-profile',
  load: async () => {
    const branding = await loadBranding();
    if (!isCommunityBrandingPending(branding) && !branding.community_forum?.enabled) return { profile: null };
    return api.get('portal/community/profile');
  },
};

/** The wallet balance. */
export const CREDIT = { key: 'account:credit', load: () => api.get('portal/credit') };

/** Crypto deposits that are still confirming: what the wallet card counts. */
export const DEPOSITS = {
  key: 'account:deposits',
  load: () => api.get('portal/crypto/deposits').then((data) => data?.summary?.confirming || []),
};

/** Every invoice, newest first: the dashboard's alert and recent list, and the invoices page. */
export const INVOICES = {
  key: 'account:invoices',
  load: () => api.get('portal/invoices', { query: { limit: 200 } }).then(asList),
};

/** Refund requests of every invoice. */
export const REFUNDS = {
  key: 'account:refunds',
  load: () => api.get('portal/refund-requests').then((data) => data?.items || []),
};

/** One invoice, with its lines. */
export const invoiceRead = (id) => ({
  key: `account:invoice:${id}`,
  load: () => api.get(`portal/invoices/${id}`),
});

/** Who the invoices are made out to: the name, company, country and address the PDFs print. */
export const BILLING = {
  key: 'account:billing-details',
  load: () => api.get('portal/billing-details'),
};

/** The customer's saved payment methods: what the invoice's one-press pay offers. */
export const PAYMENT_METHODS = {
  key: 'account:payment-methods',
  load: () => api.get('portal/payment-methods').then(asList),
};

/** Where a link goes and what its page reads, for `warmPath`. */
const WARMERS = [
  [/^\/account\/?$/, () => [ME, CREDIT, DEPOSITS, INVOICES, REFUNDS, FORUM_PROFILE]],
  [/^\/account\/invoices\/?$/, () => [INVOICES, CREDIT]],
  [/^\/account\/invoices\/([^/]+)\/?$/, (m) => [invoiceRead(m[1]), CREDIT, BILLING, REFUNDS, PAYMENT_METHODS]],
  [/^\/account\/profile\/?$/, () => [ME]],
];

/** Ask ahead for what `path`'s page will read; never throws, and does nothing for a page that reads nothing. */
export function warmPath(path) {
  const pathname = String(path || '').split('?')[0].split('#')[0];
  // The tickets live with the support code, which a link to the dashboard or to support brings in.
  if (/^\/(account|support)\/?$/.test(pathname)) {
    import('./support-data.js').then((m) => warm(m.OPEN_TICKETS.key, m.OPEN_TICKETS.load)).catch(() => {});
  }
  for (const [pattern, reads] of WARMERS) {
    const match = pathname.match(pattern);
    if (!match) continue;
    for (const read of reads(match)) warm(read.key, read.load);
    return;
  }
}
