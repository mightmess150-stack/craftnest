/**
 * Billing: the invoices list, the invoice, and how an invoice is paid.
 *
 * The list opens on what the account owes (amount due, account credit, what
 * was paid this year) and the invoice to pay next, then a table of every
 * invoice whose status, year, search and page live in the address. Pay on a
 * row opens the pay drawer over the list, so an invoice is paid without
 * leaving it, and once one is paid the drawer offers the next.
 *
 * The invoice reads as the document it is (who issued it, who it is billed
 * to, its lines, totals and payments) beside the pay panel. The pay panel
 * puts the one-press ways first, account credit when it covers the invoice
 * and the customer's saved payment method, then the wallets Stripe offers,
 * then every other way to pay as one list (`EmbeddedCheckout` with
 * `layout="list"`). Money and status come from Coritan `portal/invoices`;
 * wallet credit applies through `portal/credit` via `apply-credit`, and a
 * saved method is charged through `charge`.
 *
 * Neither page asks for a refund. The brand takes refund requests in a billing
 * ticket (`features.refund_requests.self_serve` is off), so both pages point
 * at the billing desk, and an invoice says where an earlier request stands.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import { isolateLtr, useT } from '../lib/i18n.js';
import { currencyPlaces, dateTime, money, pageLocale, parseDate, shortDate } from '../lib/format.js';
import { getQuery, navigate } from '../router.js';
import { beginSubmit, endSubmit, onVisibility } from '../lib/billing-guard.js';
import { clearPaymentQuery, isBarePaidReturn, isCancelledReturn } from '../lib/payment-resume.js';
import {
  confirmedState, gatewayFor, pollUntil, readRedirectReturn, stripReturnParams,
} from '../lib/payment-return.js';
import { refreshServices, watchServices } from '../lib/services-store.js';
import { useServices } from '../lib/use-services.js';
import { EmbeddedCheckout, invoiceTarget, quoteDual } from '../components/embedded-checkout.js';
import { CurrencyField } from '../components/currency-field.js';
import { formatDual, getCode, useDisplayCurrency } from '../lib/display-currency.js';
import { ErrorState, Spinner } from '../components/ui.js';
import { markStale, peek, useResource } from '../lib/panel-resource.js';
import { useGlide } from '../lib/panel-glide.js';
import {
  BILLING, CREDIT, INVOICES, ME, PAYMENT_METHODS, REFUNDS, invoiceRead,
} from '../lib/account-data.js';
import { useBranding } from '../lib/branding.js';
import { Select } from '../components/select.js';
import { showToast } from '../components/toast.js';
import { openWallet } from '../components/wallet-drawer.js';
import { BilledTo } from '../components/billing-details.js';
import { SavedMethodMark } from '../components/pay-marks.js';
import { Portal } from '../components/portal.js';
import { leavingClass, useOverlay } from '../components/presence.js';
import { downloadInvoicePdf, saveCsv } from '../lib/invoice-files.js';
import {
  cleanLine,
  creditCovers,
  creditCurrency,
  creditDisplay,
  creditUsd,
  dueState,
  filterInvoices,
  invoiceAmount,
  invoiceAmountDue,
  invoiceCurrency as currencyOf,
  invoiceDiscount,
  invoiceItems,
  invoiceNumber,
  invoicePaidSoFar,
  invoiceServiceId,
  invoiceStatus,
  invoiceSubtotal,
  invoiceSummary,
  invoiceTax,
  invoiceYears,
  isMoneyBack,
  isUnpaidInvoice,
  lastPaid,
  methodExpiry,
  mostUrgent,
  notesAreJson,
  paymentKind,
  pendingUpgrade,
  pickSavedMethod,
  startsService,
  readListFilters,
  refundedOn,
  toCsv,
  writeListFilters,
} from '../lib/invoices.js';
import { readIpCheckout } from '../lib/ip-order-session.js';
import { specsOf } from '../lib/catalog.js';
import { addPaymentInfo, noteUnpaid, purchase } from '../lib/tag-items.js';
import { HeardAbout } from '../components/heard-about.js';

const html = htm.bind(h);

const PAGE_SIZE = 12;

/** A read that failed answers an empty wallet, as the page always has. */
const NO_CREDIT = { balance: 0, currency: 'USD' };

/**
 * The longest the invoice holds its first paint for the wallet beside an open
 * invoice and for the billing details its document prints.
 */
const WALLET_WAIT_MS = 2000;
/** How long the charge waits for the server's quote before it shows the estimate. */
const ESTIMATE_AFTER_MS = 800;

/** A sum over several invoices: the account's invoices are issued in dollars. */
function dollars(amount) {
  return money(amount, 'USD');
}

/** One invoice's own amount, in the currency it was issued in. */
function own(invoice, amount) {
  return money(amount, currencyOf(invoice));
}

/** `2026-08-26` for a timestamp, or empty: how the CSV writes a date. */
function isoDay(value) {
  const date = parseDate(value);
  return date ? date.toISOString().slice(0, 10) : '';
}

/** The dot colour a state draws with. */
const STATE_CLASS = {
  paid: 'paid',
  refunded: 'refunded',
  cancelled: 'cancelled',
  processing: 'processing',
  overdue: 'overdue',
  today: 'soon',
  soon: 'soon',
  open: 'open',
};

/** Where an invoice stands, in a few words: paid on, due in, overdue by. */
function stateWords(t, invoice) {
  const state = dueState(invoice);
  switch (state.kind) {
    case 'paid':
      return invoice.paid_at ? t('bill.state.paid', { date: shortDate(invoice.paid_at) }) : t('bill.state.paidPlain');
    case 'refunded':
      return t('bill.state.refunded');
    case 'cancelled':
      return t('bill.state.cancelled');
    case 'processing':
      return t('bill.state.processing');
    case 'overdue':
      return t('bill.state.overdue', { count: state.days || 1 });
    case 'today':
      return t('bill.state.today');
    case 'soon':
      return t('bill.state.soon', { count: state.days || 1 });
    default:
      return invoice.due_date ? t('bill.state.open', { date: shortDate(invoice.due_date) }) : t('bill.state.openPlain');
  }
}

/** Whether a new order (`starts`) reads as due now: open, and not yet past its due date. */
function dueNow(invoice, starts) {
  return Boolean(starts) && ['today', 'soon', 'open'].includes(dueState(invoice).kind);
}

function StateText({ t, invoice, badge = false, starts = false }) {
  const now = dueNow(invoice, starts);
  const kind = now ? 'soon' : STATE_CLASS[dueState(invoice).kind] || 'open';
  return html`
    <span class=${`mcsh-bl-state mcsh-bl-state--${kind}${badge ? ' mcsh-bl-badge' : ''}`}>${now ? t('bill.state.dueNow') : stateWords(t, invoice)}</span>
  `;
}

/** A new ticket to the billing desk, about `invoice` when there is one, which comes back to `from` when cancelled. */
function billingTicketHref(t, invoice, from) {
  const query = new URLSearchParams({ department: 'billing' });
  if (invoice) query.set('subject', t('bill.help.subject', { number: invoiceNumber(invoice) }));
  query.set('from', from);
  return `/support/new?${query.toString()}`;
}

/** The account area's one way back. */
function BackLink({ href, label }) {
  return html`
    <a class="mcsh-acct-back" href=${href} onClick=${go(href)}>
      <${Icon} name="chevron-left" size=${16} />
      <span>${label}</span>
    </a>
  `;
}

/** What a row's invoice is for: its first product, and how many lines more. */
function forWords(t, invoice) {
  const { title, more } = invoiceSummary(invoice);
  return { title: title || t('bill.row.untitled'), more: more > 0 ? t('bill.row.more', { count: more }) : '' };
}

/**
 * Everything that has to follow an invoice becoming paid, wherever it was paid
 * from: the list, the dashboard's alert and the wallet are stale, and the
 * servers it pays for are being built.
 */
function afterPaid(settledRef) {
  markStale('account:invoices');
  markStale('account:credit');
  markStale('account:refunds');
  if (settledRef.current) return;
  settledRef.current = true;
  watchServices();
  refreshServices();
}

// ── The list ─────────────────────────────────────────────────────────────────

/**
 * The list's filters, read from the address and written back with
 * `replaceState`, so a filtered list can be linked to and survives a reload
 * without a history entry for every press. A change that is not a page turn
 * goes back to the first page. A link to another filter of this page arrives
 * as `popstate`, which the router sends for every navigation.
 */
function useListFilters() {
  const [filters, setFilters] = useState(() => readListFilters(window.location.search));
  useEffect(() => {
    const onPop = () => setFilters((prev) => {
      const next = readListFilters(window.location.search);
      return Object.keys(next).every((key) => String(next[key]) === String(prev[key])) ? prev : next;
    });
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const update = (patch) => setFilters((prev) => {
    const next = { ...prev, ...patch };
    if (!('page' in patch)) next.page = 1;
    const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const there = `${window.location.pathname}${writeListFilters(window.location.search, next)}${window.location.hash}`;
    if (there !== here) window.history.replaceState(window.history.state, '', there);
    return next;
  });
  return [filters, update];
}

function ListHead({ t }) {
  return html`
    <${BackLink} href="/account" label=${t('invoices.backToAccount')} />
    <header class="mcsh-bl-head">
      <div>
        <h1 class="mcsh-bl-title">${t('bill.title')}</h1>
        <p class="mcsh-bl-sub">${t('bill.lede')}</p>
      </div>
      <div class="mcsh-bl-actions">
        <a class="mcsh-bl-btn" href="/account/auto-pay" onClick=${go('/account/auto-pay')}>
          <${Icon} name="refresh-cw" size=${14} />${t('bill.autoPay')}
        </a>
        <button type="button" class="mcsh-bl-btn" onClick=${() => openWallet('methods')}>
          <${Icon} name="credit-card" size=${14} />${t('bill.paymentMethods')}
        </button>
      </div>
    </header>
  `;
}

/**
 * The list while its answer is out: the page's own words, then the summary
 * band and the table at their real sizes, drawn once the wait has lasted
 * 300 ms. It is a tree of its own, so the page that replaces it is not a page
 * that moved.
 */
function ListSkeleton({ t }) {
  return html`
    <div class="mcsh-bl" key="wait" aria-busy="true">
      <div class="mcsh-wrap mcsh-acct-wrap">
        <${ListHead} t=${t} />
        <div class="mcsh-skel mcsh-bl-overview--wait"></div>
        <div class="mcsh-bl-panel">
          <div class="mcsh-skel mcsh-bl-toolbar--wait"></div>
          ${[0, 1, 2, 3, 4, 5].map((i) => html`<div class="mcsh-skel mcsh-bl-row--wait" key=${i}></div>`)}
        </div>
      </div>
    </div>
  `;
}

function Overview({ t, list, credit, creditError }) {
  const open = list.filter(isUnpaidInvoice);
  const overdue = open.filter((inv) => dueState(inv).kind === 'overdue');
  const owed = open.reduce((sum, inv) => sum + invoiceAmountDue(inv), 0);
  const year = new Date().getFullYear();
  const paidThisYear = list.filter((inv) => invoiceStatus(inv) === 'paid' && parseDate(inv.paid_at)?.getFullYear() === year);
  const paidTotal = paidThisYear.reduce((sum, inv) => sum + invoiceAmount(inv), 0);
  const last = lastPaid(list);
  return html`
    <section class="mcsh-bl-overview" aria-label=${t('bill.overview.label')}>
      <div class="mcsh-bl-figure">
        <h2 class="mcsh-bl-figure-label">${t('bill.overview.due')}</h2>
        <p class="mcsh-bl-figure-value">${dollars(owed)}</p>
        <p class="mcsh-bl-figure-meta">
          ${open.length
            ? html`
                <span>${t('bill.overview.open', { count: open.length })}</span>
                ${overdue.length > 0 && html`<span class="mcsh-bl-state mcsh-bl-state--overdue">${t('bill.overview.overdue', { count: overdue.length })}</span>`}
              `
            : html`<span>${t('bill.overview.nothingDue')}</span>`}
        </p>
      </div>
      <div class="mcsh-bl-figure">
        <h2 class="mcsh-bl-figure-label">${t('bill.overview.credit')}</h2>
        <p class="mcsh-bl-figure-value">
          ${credit
            ? creditDisplay(credit)
            : creditError ? '—' : html`<span class="mcsh-skel mcsh-bl-figure-value--wait"></span>`}
        </p>
        <p class="mcsh-bl-figure-meta">
          <span>${t('bill.overview.creditHint')}</span>
          <button type="button" class="mcsh-bl-link" onClick=${() => openWallet()}>
            <${Icon} name="plus" size=${13} />${t('bill.overview.addFunds')}
          </button>
        </p>
      </div>
      <div class="mcsh-bl-figure">
        <h2 class="mcsh-bl-figure-label">${t('bill.overview.paidIn', { year })}</h2>
        <p class="mcsh-bl-figure-value">${dollars(paidTotal)}</p>
        <p class="mcsh-bl-figure-meta">
          <span>
            ${last
              ? `${t('bill.overview.paidCount', { count: paidThisYear.length })} · ${t('bill.overview.lastOn', { date: shortDate(last.invoice.paid_at) })}`
              : t('bill.overview.noPayments')}
          </span>
        </p>
      </div>
    </section>
  `;
}

/** The invoice to pay next, one line, with the button that pays it here. */
function NextUp({ t, invoice, more, isNew, onPay }) {
  const state = dueState(invoice);
  const number = invoiceNumber(invoice);
  const href = `/account/invoices/${invoice.id}`;
  let title;
  if (isNew) title = t('bill.next.newOrder');
  else if (state.kind === 'overdue') title = t('bill.next.overdue', { number, count: state.days || 1 });
  else if (state.kind === 'today') title = t('bill.next.today', { number });
  else if (state.kind === 'soon') title = t('bill.next.soon', { number, count: state.days || 1 });
  else if (state.kind === 'processing') title = t('bill.next.processing', { number });
  else title = invoice.due_date ? t('bill.next.open', { number, date: shortDate(invoice.due_date) }) : t('bill.next.openPlain', { number });
  const parts = [isNew ? t('bill.next.newOrderCopy', { number }) : forWords(t, invoice).title];
  if (more > 0) parts.push(t('bill.next.more', { count: more }));
  if (state.kind === 'overdue' && !isNew) parts.push(t('bill.next.suspend'));
  return html`
    <section class=${state.kind === 'overdue' ? 'mcsh-bl-next mcsh-bl-next--overdue' : 'mcsh-bl-next'} aria-label=${t('bill.next.label')}>
      <div class="mcsh-bl-next-copy">
        <p class="mcsh-bl-next-title">${title}</p>
        <p class="mcsh-bl-next-meta">${parts.join(' · ')}</p>
      </div>
      <div class="mcsh-bl-next-actions">
        ${state.kind !== 'processing' && html`
          <button type="button" class="mcsh-btn mcsh-btn-accent" onClick=${() => onPay(invoice)}>
            ${t('bill.next.pay', { amount: own(invoice, invoiceAmountDue(invoice)) })}
          </button>
        `}
        <a class="mcsh-bl-btn" href=${href} onClick=${go(href)}>${t('bill.next.view')}</a>
      </div>
    </section>
  `;
}

function InvoiceRow({ t, invoice, starts, onPay, onPdf, pdfBusy }) {
  const href = `/account/invoices/${invoice.id}`;
  const number = invoiceNumber(invoice);
  const what = forWords(t, invoice);
  const open = isUnpaidInvoice(invoice);
  const part = open && invoicePaidSoFar(invoice) > 0;
  return html`
    <tr class="mcsh-bl-row" onClick=${() => navigate(href)}>
      <td><a class="mcsh-bl-number" href=${href} onClick=${(e) => { e.stopPropagation(); go(href)(e); }}>${number}</a></td>
      <td>${shortDate(invoice.created_at)}</td>
      <td title=${what.title}><span class="mcsh-bl-what">${what.title}</span>${what.more && html`<span class="mcsh-bl-more">${what.more}</span>`}</td>
      <td><${StateText} t=${t} invoice=${invoice} starts=${starts} /></td>
      <td class="mcsh-bl-num-cell">
        <span class="mcsh-bl-amount">${own(invoice, invoiceAmount(invoice))}</span>
        ${part && html`<span class="mcsh-bl-amount-note">${t('bill.row.left', { amount: own(invoice, invoiceAmountDue(invoice)) })}</span>`}
      </td>
      <td>
        <div class="mcsh-bl-row-actions" onClick=${(e) => e.stopPropagation()}>
          ${open && !invoice.payment_processing && html`
            <button
              type="button"
              class="mcsh-bl-btn mcsh-bl-btn--pay mcsh-bl-btn--sm"
              aria-label=${t('bill.row.payLabel', { number })}
              onClick=${() => onPay(invoice)}
            >${t('bill.row.pay')}</button>
          `}
          <button
            type="button"
            class="mcsh-bl-icon-btn"
            aria-label=${t('bill.row.pdf', { number })}
            title=${t('bill.row.pdf', { number })}
            disabled=${pdfBusy === invoice.id}
            onClick=${() => onPdf(invoice)}
          >
            <${Icon} name=${pdfBusy === invoice.id ? 'loader' : 'download'} size=${15} />
          </button>
        </div>
      </td>
    </tr>
  `;
}

function InvoiceCard({ t, invoice, starts }) {
  const href = `/account/invoices/${invoice.id}`;
  const what = forWords(t, invoice);
  const part = isUnpaidInvoice(invoice) && invoicePaidSoFar(invoice) > 0;
  return html`
    <div class="mcsh-bl-card-item">
      <a class="mcsh-bl-card" href=${href} onClick=${go(href)}>
        <span class="mcsh-bl-number">${invoiceNumber(invoice)}</span>
        <span class="mcsh-bl-card-end">
          <span class="mcsh-bl-amount">${own(invoice, invoiceAmount(invoice))}</span>
          ${part && html`<span class="mcsh-bl-amount-note">${t('bill.row.left', { amount: own(invoice, invoiceAmountDue(invoice)) })}</span>`}
        </span>
        <span class="mcsh-bl-what">${what.title}${what.more && html`<span class="mcsh-bl-more">${what.more}</span>`}</span>
        <span class="mcsh-bl-card-meta">
          <${StateText} t=${t} invoice=${invoice} starts=${starts} />
          <span class="mcsh-bl-card-date">${shortDate(invoice.created_at)}</span>
        </span>
      </a>
    </div>
  `;
}

function ListFoot({ t }) {
  const href = billingTicketHref(t, null, '/account/invoices');
  return html`
    <footer class="mcsh-bl-foot">
      <p>${t('bill.foot.copy')}</p>
      <div class="mcsh-bl-foot-links">
        <a class="mcsh-bl-link" href=${href} onClick=${go(href)}><${Icon} name="message-square" size=${13} />${t('bill.foot.ticket')}</a>
        <a class="mcsh-bl-link" href="/refund-policy" onClick=${go('/refund-policy')}>${t('bill.foot.policy')}</a>
      </div>
    </footer>
  `;
}

export function InvoicesPage() {
  const t = useT('account');
  const { data: invoices, error: loadError, reload } = useResource(INVOICES.key, INVOICES.load, {
    words: (err) => formatApiError(err) || 'failed',
  });
  const creditRes = useResource(CREDIT.key, CREDIT.load, { words: () => 'failed' });
  const [filters, update] = useListFilters();
  const services = useServices({ poll: false }).items;
  const [pdfBusy, setPdfBusy] = useState(null);
  const [paying, setPaying] = useState(null);
  const justCreated = getQuery().new === 'true';
  // A filter or a page that shortens the list slides what is under it up.
  useGlide();

  const list = invoices || [];
  const unpaid = useMemo(() => list.filter(isUnpaidInvoice), [invoices]);
  const counts = useMemo(() => {
    const out = { all: list.length, unpaid: 0, paid: 0, refunded: 0, cancelled: 0 };
    for (const inv of list) {
      const status = invoiceStatus(inv);
      if (status in out) out[status] += 1;
    }
    return out;
  }, [invoices]);
  const years = useMemo(() => invoiceYears(list), [invoices]);
  const filtered = useMemo(() => filterInvoices(list, filters), [invoices, filters.status, filters.q, filters.year]);

  if (invoices === null) {
    if (loadError) {
      return html`
        <div class="mcsh-bl"><div class="mcsh-wrap mcsh-acct-wrap"><${ErrorState} message=${loadError} onRetry=${reload} /></div></div>
      `;
    }
    return html`<${ListSkeleton} t=${t} />`;
  }

  // After an order the invoice to pay is the one it just made, the newest; otherwise the one due soonest.
  const next = justCreated && unpaid.length ? unpaid[0] : mostUrgent(unpaid);
  const nextStarts = next ? startsService(next, services) === true : false;
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(filters.page, pageCount);
  const start = (safePage - 1) * PAGE_SIZE;
  const visible = filtered.slice(start, start + PAGE_SIZE);
  const narrowed = filters.status !== 'all' || Boolean(filters.q) || Boolean(filters.year);

  const tabs = [
    { key: 'all', label: t('bill.tabs.all'), count: counts.all },
    { key: 'unpaid', label: t('bill.tabs.open'), count: counts.unpaid },
    { key: 'paid', label: t('bill.tabs.paid'), count: counts.paid },
    { key: 'refunded', label: t('bill.tabs.refunded'), count: counts.refunded },
    { key: 'cancelled', label: t('bill.tabs.cancelled'), count: counts.cancelled },
  ];
  const yearOptions = [
    { value: '', label: t('bill.tools.allYears') },
    ...years.map((year) => ({ value: String(year), label: String(year) })),
  ];

  /** The open invoice to offer after `paidId` is paid: the one due soonest of the rest. */
  const nextAfter = (paidId) => mostUrgent(unpaid.filter((inv) => inv.id !== paidId));

  async function pdf(invoice) {
    if (pdfBusy) return;
    setPdfBusy(invoice.id);
    try {
      await downloadInvoicePdf(invoice);
    } catch (err) {
      showToast(formatApiError(err) || t('bill.pdfFailed'), 'error');
    } finally {
      setPdfBusy(null);
    }
  }

  function exportCsv() {
    const header = [
      t('bill.csv.number'), t('bill.csv.issued'), t('bill.csv.due'), t('bill.csv.paidOn'), t('bill.csv.status'),
      t('bill.csv.description'), t('bill.csv.subtotal'), t('bill.csv.discount'), t('bill.csv.tax'), t('bill.csv.total'),
      t('bill.csv.amountPaid'), t('bill.csv.currency'),
    ];
    const rows = filtered.map((inv) => {
      const code = currencyOf(inv);
      const fixed = (n) => Number(n || 0).toFixed(currencyPlaces(code));
      const discount = invoiceDiscount(inv)?.amount || 0;
      return [
        invoiceNumber(inv), isoDay(inv.created_at), isoDay(inv.due_date), isoDay(inv.paid_at), stateWords(t, inv),
        invoiceItems(inv).filter((item) => item?.item_type !== 'discount').map((item) => cleanLine(item.description)).filter(Boolean).join('; '),
        fixed(invoiceSubtotal(inv) + discount), fixed(discount), fixed(invoiceTax(inv)), fixed(invoiceAmount(inv)),
        fixed(invoicePaidSoFar(inv)), code,
      ];
    });
    saveCsv(toCsv(header, rows), filters.year ? `invoices-${filters.year}.csv` : 'invoices.csv');
  }

  return html`
    <div class="mcsh-bl" key="page">
      <div class="mcsh-wrap mcsh-acct-wrap">
        <${ListHead} t=${t} />
        <${Overview} t=${t} list=${list} credit=${creditRes.data} creditError=${Boolean(creditRes.error)} />
        ${next && html`
          <${NextUp}
            t=${t}
            invoice=${next}
            more=${unpaid.length - 1}
            isNew=${justCreated || nextStarts}
            onPay=${(inv) => setPaying(inv.id)}
          />
        `}

        <section class="mcsh-bl-panel" aria-label=${t('bill.title')}>
          <div class="mcsh-bl-toolbar">
            <div class="mcsh-bl-tabs" role="group" aria-label=${t('bill.tabs.label')}>
              ${tabs.map((tab) => html`
                <button
                  type="button"
                  key=${tab.key}
                  class=${filters.status === tab.key ? 'mcsh-bl-tab mcsh-bl-tab--on' : 'mcsh-bl-tab'}
                  aria-pressed=${filters.status === tab.key ? 'true' : 'false'}
                  onClick=${() => update({ status: tab.key })}
                >
                  ${tab.label}
                  <span class="mcsh-bl-tab-count">${tab.count}</span>
                </button>
              `)}
            </div>
            <div class="mcsh-bl-tools">
              ${(years.length > 1 || filters.year) && html`
                <div class="mcsh-bl-year">
                  <${Select}
                    id="invoice-year"
                    value=${filters.year}
                    options=${yearOptions}
                    onChange=${(year) => update({ year })}
                    aria-label=${t('bill.tools.year')}
                  />
                </div>
              `}
              <label class="mcsh-bl-search">
                <${Icon} name="search" size=${14} />
                <span class="mcsh-sr-only">${t('bill.tools.searchLabel')}</span>
                <input
                  type="search"
                  maxlength="100"
                  placeholder=${t('bill.tools.search')}
                  value=${filters.q}
                  onInput=${(e) => update({ q: e.target.value })}
                />
              </label>
              <button
                type="button"
                class="mcsh-bl-btn mcsh-bl-btn--icon"
                aria-label=${t('bill.tools.export')}
                title=${t('bill.tools.export')}
                disabled=${filtered.length === 0}
                onClick=${exportCsv}
              >
                <${Icon} name="download" size=${15} />
              </button>
            </div>
          </div>

          ${visible.length === 0
            ? html`
                <div class="mcsh-bl-empty">
                  <span class="mcsh-bl-empty-mark"><${Icon} name="file-text" size=${20} /></span>
                  <h2>${list.length ? t('bill.empty.filtered') : t('bill.empty.none')}</h2>
                  <p>${list.length ? t('bill.empty.filteredCopy') : t('bill.empty.noneCopy')}</p>
                  ${!list.length
                    ? html`<a class="mcsh-btn mcsh-btn-accent" href="/products" onClick=${go('/products')}>${t('bill.empty.browse')}</a>`
                    : narrowed && html`
                        <button type="button" class="mcsh-bl-btn" onClick=${() => update({ status: 'all', q: '', year: '' })}>
                          ${t('bill.empty.clear')}
                        </button>
                      `}
                </div>
              `
            : html`
                <div class="mcsh-bl-table-wrap">
                  <table class="mcsh-bl-table">
                    <colgroup>
                      <col class="mcsh-bl-col-number" />
                      <col class="mcsh-bl-col-date" />
                      <col />
                      <col class="mcsh-bl-col-state" />
                      <col class="mcsh-bl-col-amount" />
                      <col class="mcsh-bl-col-actions" />
                    </colgroup>
                    <thead>
                      <tr>
                        <th scope="col">${t('bill.table.invoice')}</th>
                        <th scope="col">${t('bill.table.issued')}</th>
                        <th scope="col">${t('bill.table.for')}</th>
                        <th scope="col">${t('bill.table.status')}</th>
                        <th scope="col" class="mcsh-bl-num-cell">${t('bill.table.amount')}</th>
                        <th scope="col"><span class="mcsh-sr-only">${t('bill.table.actions')}</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      ${visible.map((inv) => html`
                        <${InvoiceRow} key=${inv.id} t=${t} invoice=${inv} starts=${startsService(inv, services) === true} onPay=${(row) => setPaying(row.id)} onPdf=${pdf} pdfBusy=${pdfBusy} />
                      `)}
                    </tbody>
                  </table>
                </div>
                <div class="mcsh-bl-cards">
                  ${visible.map((inv) => html`<${InvoiceCard} key=${inv.id} t=${t} invoice=${inv} starts=${startsService(inv, services) === true} />`)}
                </div>
              `}

          ${pageCount > 1 && html`
            <div class="mcsh-bl-pager">
              <span>${t('bill.pager.range', { from: start + 1, to: Math.min(start + PAGE_SIZE, filtered.length), total: filtered.length })}</span>
              <div class="mcsh-bl-pager-btns">
                <button
                  type="button"
                  class="mcsh-bl-btn mcsh-bl-btn--sm"
                  disabled=${safePage === 1}
                  onClick=${() => update({ page: Math.max(1, safePage - 1) })}
                >${t('bill.pager.previous')}</button>
                <button
                  type="button"
                  class="mcsh-bl-btn mcsh-bl-btn--sm"
                  disabled=${safePage >= pageCount}
                  onClick=${() => update({ page: Math.min(pageCount, safePage + 1) })}
                >${t('bill.pager.next')}</button>
              </div>
            </div>
          `}
        </section>

        <${ListFoot} t=${t} />
      </div>
      ${paying != null && html`
        <${PaySheet}
          invoiceId=${paying}
          nextAfter=${nextAfter}
          onPayNext=${(inv) => setPaying(inv.id)}
          onClose=${() => setPaying(null)}
        />
      `}
    </div>
  `;
}

// ── Paying ───────────────────────────────────────────────────────────────────

/**
 * What the customer will be charged for `due`, in the pay currency: the
 * server's quote when it has answered, and until then the display layer's
 * estimate (`about`). The dollars it stands for sit beneath it.
 */
function ChargeAmount({ t, due, charge, invoiceCurrency }) {
  const { code } = useDisplayCurrency();
  const quoted = Boolean(charge && charge.quote);
  // A quote usually answers within a moment, so the estimate only shows when it is slow:
  // otherwise every change of currency flashed "about" and took it away again.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (quoted) return undefined;
    const timer = setTimeout(() => setSlow(true), ESTIMATE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [quoted, code]);
  if (quoted) {
    const dual = quoteDual(charge.quote);
    return html`
      <span class="mcsh-money">
        <span class="mcsh-money__primary">${dual.primary}</span>
        ${dual.secondaryUsd && html`<span class="mcsh-money__est">${dual.secondaryUsd}</span>`}
      </span>
    `;
  }
  if (invoiceCurrency !== 'USD') return html`<span class="mcsh-money__est">${t('invoiceDetail.chargePending')}</span>`;
  const estimate = formatDual(due);
  return html`
    <span class=${slow ? 'mcsh-money' : 'mcsh-money is-waiting'} aria-busy=${slow ? 'false' : 'true'}>
      <span class="mcsh-money__primary">${t('invoiceDetail.chargeAbout', { amount: estimate.primary })}</span>
      ${estimate.secondaryUsd && html`<span class="mcsh-money__est">${estimate.secondaryUsd}</span>`}
    </span>
  `;
}

/**
 * The pay panel. The one-press ways come first: account credit when it
 * covers what is due, and the customer's saved payment method, charged in
 * the pay currency. Under them Apple Pay and Google Pay, asked for as soon as
 * the panel draws, then every other way as one list.
 */
function InvoicePay({ invoice, credit, loadInvoice, loadCredit, onPaidWith, starts = false }) {
  const t = useT('account');
  const invoiceId = invoice.id;
  // What the customer pays in follows the display currency; the picker here
  // changes it, and the embed asks the server for the charge again.
  const { code: payCode } = useDisplayCurrency();
  const methodsRes = useResource(PAYMENT_METHODS.key, PAYMENT_METHODS.load, { words: () => 'failed' });
  const [charge, setCharge] = useState(null);
  const [payHeld, setPayHeld] = useState(false);
  const [payError, setPayError] = useState('');
  // A calm word about a payment that is on its way or needs the bank: `{ text, url }`.
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState('');
  const tagged = useRef('');

  const invoiceCurrency = String(invoice.currency || 'USD').toUpperCase();
  const due = invoiceAmountDue(invoice);
  const balance = creditUsd(credit);
  const covers = creditCovers(invoice, credit);
  const canCredit = due > 0 && covers != null && covers >= due;
  // The wallet is in dollars: what it keeps after paying is known only when the invoice is too.
  const sameCurrency = creditCurrency(credit) === invoiceCurrency;
  const settling = !!invoice.payment_processing;
  const saved = pickSavedMethod(methodsRes.data);
  const fast = !settling && (canCredit || Boolean(saved));
  // Whether a one-press way exists decides whether the list opens a method,
  // so the list waits for the saved methods rather than redraw under them.
  const methodsKnown = methodsRes.data != null || methodsRes.error !== '';
  const expiry = saved ? methodExpiry(saved) : '';

  /**
   * Card and the extended methods are collected on this page. The hosted
   * redirect stays reachable only from inside the embed, for a gateway that
   * hands back no embed token.
   */
  const payTarget = useMemo(() => invoiceTarget(invoiceId), [invoiceId]);
  const returnUrl = `${window.location.origin}/account/invoices/${invoiceId}?paid=1`;
  const cancelUrl = `${window.location.origin}/account/invoices/${invoiceId}?cancelled=1`;

  /** The first way of paying the buyer chooses on this view is `add_payment_info`. */
  function chosePayment(method) {
    if (tagged.current === String(invoiceId)) return;
    tagged.current = String(invoiceId);
    addPaymentInfo(invoice, method === 'balance' ? 'account_balance' : method === 'express' ? 'apple_pay_google_pay' : method);
  }

  async function onEmbeddedSettled(message, outcome) {
    setPayError('');
    if (outcome && outcome.paidWith && onPaidWith) onPaidWith(outcome.paidWith);
    try {
      await loadInvoice();
      await loadCredit();
    } catch { /* the poll already gave it every chance */ }
  }

  async function payWithCredit() {
    chosePayment('balance');
    if (!beginSubmit(`credit:${invoiceId}`)) return;
    setBusy('credit');
    setPayError('');
    setNotice(null);
    try {
      await api.post(`portal/invoices/${invoiceId}/apply-credit`);
      await loadCredit();
      await loadInvoice();
    } catch (err) {
      setPayError(formatApiError(err) || t('invoiceDetail.failedPayInvoice'));
    } finally {
      setBusy('');
      endSubmit(`credit:${invoiceId}`);
    }
  }

  async function payWithSaved() {
    if (!saved) return;
    chosePayment('saved_method');
    if (!beginSubmit(`saved:${invoiceId}`)) return;
    setBusy('saved');
    setPayError('');
    setNotice(null);
    try {
      const res = await api.post(`portal/invoices/${invoiceId}/charge`, null, {
        query: { payment_method_id: saved.id, currency: payCode },
      });
      if (res && res.status === 'pending') {
        // A bank debit takes days; the invoice settles by itself when it clears.
        setNotice({ text: res.message || t('bill.pay.pending') });
        await loadInvoice();
        return;
      }
      if (res && res.status === 'requires_action') {
        setNotice({ text: t('bill.pay.action'), url: res.requires_action_url || '' });
        return;
      }
      if (onPaidWith) onPaidWith(saved.display_label || '');
      await loadInvoice();
      await loadCredit();
    } catch (err) {
      const words = formatApiError(err) || t('bill.pay.failed');
      // A refusal before any charge (another currency, a card that cannot take it) is for reading, not an error.
      if (err && (err.status === 400 || err.status === 409)) setNotice({ text: words });
      else setPayError(words);
    } finally {
      setBusy('');
      endSubmit(`saved:${invoiceId}`);
    }
  }

  return html`
    <section class="mcsh-bl-pay" aria-label=${t('bill.pay.label')}>
      <div class="mcsh-bl-pay-head">
        <p class="mcsh-bl-pay-label">${t('bill.pay.amountDue')}</p>
        <p class="mcsh-bl-pay-amount">${money(due, invoiceCurrency)}</p>
        <p class="mcsh-bl-pay-due">
          <${StateText} t=${t} invoice=${invoice} starts=${starts} />
          ${invoice.due_date && dueState(invoice).kind !== 'open' && !dueNow(invoice, starts) && html`<span>${shortDate(invoice.due_date)}</span>`}
        </p>
        <div class="mcsh-bl-pay-currency">
          <label for="invoice-pay-currency">${t('payCurrency.payIn')}</label>
          <${CurrencyField} id="invoice-pay-currency" disabled=${busy !== '' || payHeld || !!invoice.payment_processing} />
        </div>
        ${payCode !== invoiceCurrency && !(charge && charge.error) && html`
          <div class="mcsh-bl-pay-charge">
            <span>${t('invoiceDetail.youWillPay')}</span>
            <${ChargeAmount} t=${t} due=${due} charge=${charge} invoiceCurrency=${invoiceCurrency} />
          </div>
        `}
      </div>
      <div class="mcsh-bl-pay-body">
        ${payError && html`<p class="mcsh-invd-error" role="alert">${payError}</p>`}
        ${notice && html`
          <div class="mcsh-embed-note mcsh-bl-pay-notice" role="status">
            <p>${notice.text}</p>
            ${notice.url && html`<a href=${notice.url} target="_blank" rel="noopener noreferrer">${t('bill.pay.actionLink')}</a>`}
          </div>
        `}
        ${!methodsKnown && !settling
          ? html`<div class="mcsh-invd-pay-boot"><${Spinner} size=${20} /></div>`
          : html`
            ${canCredit && !settling && html`
              <button type="button" class="mcsh-bl-fast" disabled=${busy !== '' || payHeld} onClick=${payWithCredit}>
                <span class="mcsh-bl-fast-mark"><${Icon} name="wallet" size=${16} /></span>
                <span class="mcsh-bl-fast-title">
                  ${busy === 'credit' ? t('bill.pay.paying') : t('bill.pay.credit', { amount: money(due, invoiceCurrency) })}
                </span>
                <span class="mcsh-bl-fast-sub">
                  ${sameCurrency
                    ? t('bill.pay.creditLeft', { balance: creditDisplay(credit), left: money(Math.max(0, balance - due), invoiceCurrency) })
                    : t('bill.pay.creditHas', { balance: creditDisplay(credit) })}
                </span>
              </button>
            `}
            ${saved && !settling && html`
              <button
                type="button"
                class=${canCredit ? 'mcsh-bl-fast mcsh-bl-fast--second' : 'mcsh-bl-fast'}
                disabled=${busy !== '' || payHeld}
                onClick=${payWithSaved}
              >
                <span class="mcsh-bl-fast-mark"><${SavedMethodMark} method=${saved} /></span>
                <span class="mcsh-bl-fast-title">
                  ${busy === 'saved' ? t('bill.pay.paying') : t('bill.pay.saved', { method: saved.display_label || t('bill.pay.savedPlain') })}
                </span>
                <span class="mcsh-bl-fast-sub">${expiry ? t('bill.pay.savedExpires', { date: expiry }) : t('bill.pay.savedSub')}</span>
              </button>
            `}
            <${EmbeddedCheckout}
              target=${payTarget}
              currency=${payCode}
              invoiceCurrency=${invoiceCurrency}
              onCharge=${setCharge}
              onPaymentState=${(state) => setPayHeld(state.held)}
              amountUsd=${due}
              returnUrl=${returnUrl}
              cancelUrl=${cancelUrl}
              onSettled=${onEmbeddedSettled}
              onAmountChanged=${() => { loadInvoice().catch(() => {}); }}
              onMethod=${chosePayment}
              settling=${!!invoice.payment_processing}
              otherPaying=${busy !== ''}
              waitForInteraction=${false}
              orLine=${t('bill.pay.or')}
              orAlways=${fast}
              layout="list"
              collapsed=${fast}
            />
          `}
        <p class="mcsh-bl-pay-foot"><${Icon} name="lock" size=${12} />${t('bill.pay.secure')}</p>
      </div>
    </section>
  `;
}

/**
 * The pay drawer over the list: the invoice's own pay panel, without leaving
 * the list. Once the invoice is paid it says so and offers the next open one.
 */
function PaySheet({ invoiceId, nextAfter, onPayNext, onClose }) {
  const t = useT('account');
  const tc = useT('common');
  const { leaving, close } = useOverlay(onClose);
  const closeRef = useRef(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e) => {
      // Escape closes an open list first (the pay currency, a menu), and the drawer on the next press.
      if (e.key !== 'Escape' || document.querySelector('.mcsh-pick.is-open, .mcsh-cur-field.is-open, .mcsh-dd--cur')) return;
      close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  return html`
    <${Portal}>
      <div class=${leavingClass('mcsh-bl-sheet-scrim', leaving)} onClick=${close}></div>
      <aside
        class=${leavingClass('mcsh-bl-sheet', leaving)}
        role="dialog"
        aria-modal="true"
        aria-labelledby="bl-sheet-title"
      >
        <header class="mcsh-bl-sheet-head">
          <h2 id="bl-sheet-title">${t('bill.sheet.title')}</h2>
          <button type="button" class="mcsh-bl-icon-btn" ref=${closeRef} aria-label=${tc('actions.close')} onClick=${close}>
            <${Icon} name="x" size=${18} />
          </button>
        </header>
        <div class="mcsh-bl-sheet-body">
          <${PaySheetBody}
            key=${invoiceId}
            invoiceId=${invoiceId}
            nextAfter=${nextAfter}
            onPayNext=${onPayNext}
            onDone=${close}
          />
        </div>
      </aside>
    <//>
  `;
}

function PaySheetBody({ invoiceId, nextAfter, onPayNext, onDone }) {
  const t = useT('account');
  const read = useMemo(() => invoiceRead(invoiceId), [invoiceId]);
  const invoiceRes = useResource(read.key, read.load, { words: (err) => formatApiError(err) || 'failed' });
  const creditRes = useResource(CREDIT.key, CREDIT.load, { words: () => 'failed' });
  const services = useServices({ poll: false }).items;
  const settled = useRef(false);
  const tagged = useRef(false);
  const invoice = invoiceRes.data;
  const credit = creditRes.data || (creditRes.error ? NO_CREDIT : null);

  async function loadInvoice() {
    const data = await api.get(`portal/invoices/${invoiceId}`);
    invoiceRes.setData(data);
    if (invoiceStatus(data) === 'paid') {
      afterPaid(settled);
      if (!tagged.current) {
        tagged.current = true;
        purchase(data, { returned: false, email: peek(ME.key)?.data?.email });
      }
    }
    return data;
  }

  if (!invoice) {
    return invoiceRes.error
      ? html`<p class="mcsh-invd-error" role="alert">${invoiceRes.error}</p>`
      : html`<div class="mcsh-skel mcsh-bl-sheet--wait"></div>`;
  }

  const status = invoiceStatus(invoice);
  const number = invoiceNumber(invoice);
  const href = `/account/invoices/${invoice.id}`;
  const what = forWords(t, invoice);

  if (status === 'paid') {
    const next = nextAfter(invoice.id);
    return html`
      <div class="mcsh-bl-done" role="status">
        <span class="mcsh-bl-receipt-mark"><${Icon} name="check" size=${22} /></span>
        <h3>${t('bill.sheet.doneTitle')}</h3>
        <p>${t('bill.sheet.doneCopy', { number, amount: own(invoice, invoiceAmount(invoice)) })}</p>
        <div class="mcsh-bl-done-actions">
          ${next && html`
            <button type="button" class="mcsh-btn mcsh-btn-accent" onClick=${() => onPayNext(next)}>
              ${t('bill.sheet.next', { number: invoiceNumber(next), amount: own(next, invoiceAmountDue(next)) })}
            </button>
          `}
          <button type="button" class="mcsh-bl-btn" onClick=${onDone}>${t('bill.sheet.done')}</button>
          <a class="mcsh-bl-link mcsh-bl-done-link" href=${href} onClick=${go(href)}>${t('bill.sheet.view')}</a>
        </div>
      </div>
    `;
  }

  return html`
    <div class="mcsh-bl-sheet-summary">
      <span class="mcsh-bl-number">${number}</span>
      <span class="mcsh-bl-what">${what.title}${what.more && html`<span class="mcsh-bl-more">${what.more}</span>`}</span>
      <a class="mcsh-bl-link" href=${href} onClick=${go(href)}>${t('bill.sheet.view')}</a>
    </div>
    ${status === 'unpaid'
      ? html`
          <${InvoicePay}
            invoice=${invoice}
            credit=${credit}
            loadInvoice=${loadInvoice}
            loadCredit=${() => creditRes.reload()}
            starts=${startsService(invoice, services) === true}
          />
        `
      : html`<p class="mcsh-bl-sheet-closed">${t('bill.sheet.closed')}</p>`}
  `;
}

// ── The invoice ──────────────────────────────────────────────────────────────

/** The invoice while its answer is out: the page's frame at the size it will have. */
function InvoiceSkeleton({ t }) {
  return html`
    <div class="mcsh-bl" key="wait" aria-busy="true">
      <div class="mcsh-wrap mcsh-acct-wrap">
        <${BackLink} href="/account/invoices" label=${t('invoiceDetail.backToInvoices')} />
        <div class="mcsh-bl-head">
          <div class="mcsh-skel mcsh-bl-title--wait"></div>
        </div>
        <div class="mcsh-bl-invoice-grid">
          <div class="mcsh-skel mcsh-bl-doc--wait"></div>
          <div class="mcsh-skel mcsh-bl-pay--wait"></div>
        </div>
      </div>
    </div>
  `;
}

/** A line above the document when the invoice needs one: settling, retries stopped, overdue, a retry to come. */
function InvoiceAlert({ t, invoice, starts }) {
  const state = dueState(invoice);
  const retry = invoice.retry || null;
  const open = invoiceStatus(invoice) === 'unpaid';
  const retryLine = retry && !retry.retries_exhausted && retry.next_retry_at
    ? t('bill.alert.retry', { date: shortDate(retry.next_retry_at) })
    : '';
  let alert = null;
  if (state.kind === 'processing') alert = { tone: 'info', icon: 'clock', text: t('bill.alert.processing') };
  // Nothing on a new order is running yet, so there is nothing to keep running or suspend.
  else if (open && starts) {
    alert = {
      tone: state.kind === 'overdue' ? 'danger' : 'info',
      icon: state.kind === 'overdue' ? 'alert-triangle' : 'clock',
      text: t('bill.next.newOrderCopy', { number: invoiceNumber(invoice) }),
    };
  } else if (open && retry?.retries_exhausted) alert = { tone: 'danger', icon: 'alert-triangle', text: t('bill.alert.retriesDone') };
  else if (state.kind === 'overdue') {
    alert = { tone: 'danger', icon: 'alert-triangle', text: t('bill.alert.overdue', { count: state.days || 1 }), more: retryLine };
  } else if (retryLine) alert = { tone: 'info', icon: 'refresh-cw', text: retryLine };
  if (!alert) return null;
  return html`
    <div class=${`mcsh-bl-alert mcsh-bl-alert--${alert.tone}`} role=${alert.tone === 'danger' ? 'alert' : 'status'}>
      <${Icon} name=${alert.icon} size=${16} />
      <p>${alert.text}${alert.more ? html` <strong>${alert.more}</strong>` : ''}</p>
    </div>
  `;
}

/** Every payment, refund and chargeback booked on the invoice, oldest first, by how it was made. */
function PaymentsSection({ t, invoice }) {
  const rows = Array.isArray(invoice.payments) ? invoice.payments : [];
  if (!rows.length) return null;
  return html`
    <section class="mcsh-bl-doc-section">
      <h2>${t('bill.doc.payments')}</h2>
      <ul class="mcsh-bl-history">
        ${rows.map((payment) => {
          const back = isMoneyBack(payment);
          const code = String(payment.currency || currencyOf(invoice)).toUpperCase();
          const charged = payment.charge_amount != null && payment.charge_currency
            && String(payment.charge_currency).toUpperCase() !== code;
          return html`
            <li key=${payment.id} class=${back ? 'is-back' : ''}>
              <span class="mcsh-bl-history-when" title=${dateTime(payment.created_at)}>${shortDate(payment.created_at)}</span>
              <span class="mcsh-bl-history-what">
                ${t(`bill.kind.${paymentKind(payment)}`)}
                ${charged && html`<small>${t('payCurrency.charged', { amount: money(Math.abs(Number(payment.charge_amount)), payment.charge_currency) })}</small>`}
              </span>
              <span class="mcsh-bl-history-amt">${back ? '−' : ''}${money(Math.abs(Number(payment.amount) || 0), code)}</span>
            </li>
          `;
        })}
      </ul>
    </section>
  `;
}

/** The invoice as it is printed: who issued it and to whom, the dates, the lines and what they add up to. */
function InvoiceDocument({ t, invoice }) {
  const branding = useBranding();
  const status = invoiceStatus(invoice);
  const open = status === 'unpaid';
  const number = invoiceNumber(invoice);
  const serviceId = invoiceServiceId(invoice);
  const total = invoiceAmount(invoice);
  const due = invoiceAmountDue(invoice);
  const subtotal = invoiceSubtotal(invoice);
  const tax = invoiceTax(invoice);
  const discount = invoiceDiscount(invoice);
  const paidSoFar = invoicePaidSoFar(invoice);
  const back = refundedOn(invoice);
  // Discount lines are taken off in the totals, under the lines they discount.
  const items = invoiceItems(invoice).filter((item) => item?.item_type !== 'discount');
  const upgrade = pendingUpgrade(invoice);
  // `new_plan_specs` is the product's raw merchandising metadata, whose keys
  // are `disk_gb` / `vcpu`; reading `storage_gb` / `vcpu_count` printed a
  // bare "GB" and "undefined cores". Normalise it like the plan cards do.
  const specs = upgrade?.new_plan_specs ? specsOf({ metadata: upgrade.new_plan_specs }) : null;
  const notes = invoice.notes && !notesAreJson(invoice.notes) ? invoice.notes : '';
  const fallbackTitle = upgrade ? t('invoiceDetail.serverUpgrade') : t('invoiceDetail.subscriptionService');
  const quantity = (n) => {
    const value = Number(n) || 1;
    return Number.isInteger(value) ? String(value) : value.toLocaleString(pageLocale());
  };

  return html`
    <article class="mcsh-bl-doc" aria-label=${t('bill.doc.label', { number })}>
      <div class="mcsh-bl-doc-head">
        <div class="mcsh-bl-issuer">
          <img src="/assets/images/logo-128.webp" alt="" width="36" height="36" />
          <div>
            <p class="mcsh-bl-issuer-name" translate="no">${branding.company_name || ''}</p>
            <p class="mcsh-bl-issuer-sub">${branding.support_email || ''}</p>
          </div>
        </div>
        <div class="mcsh-bl-doc-kind">
          <p class="mcsh-bl-doc-word">${t('bill.doc.word')}</p>
          <p class="mcsh-bl-doc-number">${number}</p>
        </div>
      </div>

      <div class="mcsh-bl-doc-meta">
        <${BilledTo} />
        <div>
          <p class="mcsh-bl-label">${t('bill.doc.details')}</p>
          <dl class="mcsh-bl-dates">
            <div><dt>${t('bill.doc.issued')}</dt><dd>${shortDate(invoice.created_at)}</dd></div>
            <div>
              <dt>${t('bill.doc.due')}</dt>
              <dd class=${dueState(invoice).kind === 'overdue' ? 'is-late' : ''}>${shortDate(invoice.due_date)}</dd>
            </div>
            ${invoice.paid_at && html`<div><dt>${t('bill.doc.paid')}</dt><dd class="is-done">${shortDate(invoice.paid_at)}</dd></div>`}
            ${serviceId && html`
              <div>
                <dt>${t('bill.doc.subscription')}</dt>
                <dd>
                  <a class="mcsh-bl-link" href=${`/account/subscriptions/${serviceId}`} onClick=${go(`/account/subscriptions/${serviceId}`)}>#${serviceId}</a>
                </dd>
              </div>
            `}
            <div><dt>${t('bill.doc.currency')}</dt><dd>${currencyOf(invoice)}</dd></div>
          </dl>
        </div>
      </div>

      <table class="mcsh-bl-lines">
        <thead>
          <tr>
            <th scope="col">${t('bill.doc.description')}</th>
            <th scope="col" class="is-qty">${t('bill.doc.qty')}</th>
            <th scope="col" class="is-num is-price">${t('bill.doc.unitPrice')}</th>
            <th scope="col" class="is-num">${t('bill.doc.amount')}</th>
          </tr>
        </thead>
        <tbody>
          ${upgrade
            ? html`
                <tr>
                  <td>
                    <span class="mcsh-bl-line-title">${t('invoiceDetail.serverUpgrade')}</span>
                    <span class="mcsh-bl-line-sub">${isolateLtr(`${upgrade.old_ram_gb} GB → ${upgrade.new_ram_gb} GB`)} ${t('invoiceDetail.ram')}</span>
                    ${specs && html`
                      <span class="mcsh-bl-specs">
                        ${specs.ram_gb > 0 && html`<span class="mcsh-bl-spec">${t('invoiceDetail.ram')} ${isolateLtr(`${specs.ram_gb} GB`)}</span>`}
                        ${specs.disk_gb > 0 && html`<span class="mcsh-bl-spec">${t('invoiceDetail.storageLabel')} ${isolateLtr(`${specs.disk_gb} GB`)}</span>`}
                        ${specs.vcpu > 0 && html`<span class="mcsh-bl-spec">${t('invoiceDetail.cpu')} ${t('invoiceDetail.cpuPercent', { percent: specs.vcpu * 100 })}</span>`}
                        ${upgrade.days_remaining != null && html`<span class="mcsh-bl-spec">${t('invoiceDetail.daysRemaining')} ${upgrade.days_remaining}</span>`}
                      </span>
                    `}
                  </td>
                  <td class="is-qty">1</td>
                  <td class="is-num is-price">${own(invoice, subtotal)}</td>
                  <td class="is-num">${own(invoice, subtotal)}</td>
                </tr>
              `
            : items.length
              ? items.map((item, i) => html`
                  <tr key=${i}>
                    <td><span class="mcsh-bl-line-title">${cleanLine(item.description) || fallbackTitle}</span></td>
                    <td class="is-qty">${quantity(item.quantity)}</td>
                    <td class="is-num is-price">${own(invoice, item.unit_price ?? item.total ?? item.amount)}</td>
                    <td class="is-num">${own(invoice, item.total ?? item.amount)}</td>
                  </tr>
                `)
              : html`
                  <tr>
                    <td><span class="mcsh-bl-line-title">${fallbackTitle}</span></td>
                    <td class="is-qty">1</td>
                    <td class="is-num is-price">${own(invoice, subtotal)}</td>
                    <td class="is-num">${own(invoice, subtotal)}</td>
                  </tr>
                `}
        </tbody>
      </table>

      <dl class="mcsh-bl-totals">
        <div><dt>${t('bill.doc.subtotal')}</dt><dd>${own(invoice, subtotal + (discount ? discount.amount : 0))}</dd></div>
        ${discount && html`
          <div class="is-credit">
            <dt>${discount.code ? t('bill.doc.discountCode', { code: discount.code }) : t('bill.doc.discount')}</dt>
            <dd>−${own(invoice, discount.amount)}</dd>
          </div>
        `}
        ${tax > 0 && html`<div><dt>${t('bill.doc.tax')}</dt><dd>${own(invoice, tax)}</dd></div>`}
        <div class="is-total"><dt>${t('bill.doc.total')}</dt><dd>${own(invoice, total)}</dd></div>
        ${paidSoFar > 0 && open && html`<div><dt>${t('bill.doc.paidSoFar')}</dt><dd>−${own(invoice, paidSoFar)}</dd></div>`}
        ${status === 'refunded' && back && html`<div><dt>${t('bill.doc.refunded')}</dt><dd>−${money(back.amount, back.currency)}</dd></div>`}
        ${(open || status === 'paid') && html`
          <div class="is-due"><dt>${t('bill.doc.amountDue')}</dt><dd>${own(invoice, open ? due : 0)}</dd></div>
        `}
      </dl>

      <${PaymentsSection} t=${t} invoice=${invoice} />

      ${notes && html`
        <section class="mcsh-bl-doc-section">
          <h2>${t('bill.doc.note')}</h2>
          <p class="mcsh-bl-note">${notes}</p>
        </section>
      `}

      <p class="mcsh-bl-doc-foot">${t('bill.doc.foot')}</p>
    </article>
  `;
}

/** How a payment was made, in a word or two: Card, PayPal, Crypto, Account credit. */
function methodName(t, payment) {
  const kind = paymentKind(payment);
  if (kind === 'card') return t('invoiceDetail.ways.card');
  if (kind === 'paypal') return t('invoiceDetail.ways.paypal');
  if (kind === 'crypto') return t('invoiceDetail.ways.crypto');
  return t(`bill.kind.${kind}`);
}

/** The side panel of a settled invoice: paid, refunded or cancelled, and the PDF. */
function Receipt({ t, invoice, paidWith, ipHref, ipLabel, onPdf, pdfBusy }) {
  const status = invoiceStatus(invoice);
  const invoiceCurrency = currencyOf(invoice);
  const total = invoiceAmount(invoice);
  const payments = Array.isArray(invoice.payments) ? invoice.payments : [];
  const lastIn = payments.filter((p) => !isMoneyBack(p)).pop() || null;
  // What the card or PayPal took, when that was not in the invoice's own currency.
  const chargedIn = payments
    .filter((p) => !p.is_refund && p.charge_amount != null && p.charge_currency
      && String(p.charge_currency).toUpperCase() !== invoiceCurrency)
    .pop() || null;
  const back = refundedOn(invoice);

  if (status === 'cancelled') {
    return html`
      <section class="mcsh-bl-receipt mcsh-bl-receipt--off">
        <span class="mcsh-bl-receipt-mark"><${Icon} name="ban" size=${18} /></span>
        <p class="mcsh-bl-receipt-title">${t('bill.receipt.cancelled')}</p>
        <p class="mcsh-bl-receipt-sub">${t('bill.receipt.cancelledSub')}</p>
      </section>
    `;
  }

  const refunded = status === 'refunded';
  return html`
    <section class=${refunded ? 'mcsh-bl-receipt mcsh-bl-receipt--back' : 'mcsh-bl-receipt'}>
      <span class="mcsh-bl-receipt-mark"><${Icon} name=${refunded ? 'rotate-ccw' : 'check'} size=${18} /></span>
      <p class="mcsh-bl-receipt-title">${refunded ? t('bill.receipt.refunded') : t('bill.receipt.paid')}</p>
      <p class="mcsh-bl-receipt-sub">
        ${refunded
          ? back ? t('bill.receipt.refundedSub', { amount: money(back.amount, back.currency), date: shortDate(back.at) }) : t('bill.receipt.refundedPlain')
          : t('bill.receipt.paidSub', { amount: own(invoice, total), date: shortDate(invoice.paid_at || invoice.updated_at) })}
      </p>
      <div class="mcsh-bl-receipt-note">${paidWith && html`<p>${paidWith}</p>`}</div>
      <dl>
        <div><dt>${t('bill.receipt.amount')}</dt><dd>${own(invoice, total)}</dd></div>
        ${chargedIn && html`
          <div><dt>${t('invoiceDetail.chargedLabel')}</dt><dd>${money(chargedIn.charge_amount, chargedIn.charge_currency)}</dd></div>
        `}
        ${lastIn && html`<div><dt>${t('bill.receipt.method')}</dt><dd>${methodName(t, lastIn)}</dd></div>`}
        <div><dt>${t('bill.receipt.date')}</dt><dd>${shortDate(invoice.paid_at || invoice.updated_at)}</dd></div>
      </dl>
      <button type="button" class="mcsh-bl-btn" disabled=${pdfBusy} onClick=${onPdf}>
        <${Icon} name=${pdfBusy ? 'loader' : 'download'} size=${14} />${pdfBusy ? t('bill.doc.downloading') : t('bill.receipt.pdf')}
      </button>
      ${ipHref && html`<a class="mcsh-btn mcsh-btn-accent mcsh-bl-receipt-next" href=${ipHref} onClick=${go(ipHref)}>${ipLabel}</a>`}
    </section>
  `;
}

const REFUND_STATUS_TONE = {
  pending: 'is-pending',
  approved: 'is-running',
  rejected: 'is-danger',
  withdrawn: 'is-gone',
  failed: 'is-danger',
};

/**
 * Billing help: a ticket to the billing desk, which is also where a refund is
 * asked for. A request already made on the invoice (before the desk took
 * them, or opened by staff) says where it stands, and one still pending can
 * be withdrawn.
 */
function BillingHelp({ t, invoice }) {
  const refunds = useResource(REFUNDS.key, REFUNDS.load, { words: () => 'failed' });
  const [busy, setBusy] = useState(false);
  const latest = (refunds.data || []).find((r) => Number(r.invoice_id) === Number(invoice.id)) || null;
  const href = billingTicketHref(t, invoice, `/account/invoices/${invoice.id}`);

  async function withdraw() {
    if (!latest || busy) return;
    setBusy(true);
    try {
      await api.post(`portal/refund-requests/${latest.id}/withdraw`);
      await refunds.reload();
    } catch (err) {
      showToast(formatApiError(err) || t('refunds.withdrawFailed'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return html`
    <section class="mcsh-bl-help" aria-labelledby="bl-help-title">
      <h2 id="bl-help-title"><${Icon} name="life-buoy" size=${15} />${t('bill.help.title')}</h2>
      ${latest && html`
        <div class="mcsh-bl-request">
          <div class="mcsh-bl-request-row">
            <span>${t('refunds.cardTitle')}</span>
            <span class=${`mcsh-slist-pill mcsh-refund-pill ${REFUND_STATUS_TONE[latest.status] || ''}`}>${t(`refunds.status.${latest.status}`)}</span>
          </div>
          <p class="mcsh-bl-request-when">${t('refunds.requestedOn', { date: shortDate(latest.created_at) })}</p>
          ${latest.status === 'pending' && html`<p>${t('refunds.pendingNote')}</p>`}
          ${latest.status === 'approved' && html`
            <p>${latest.resolution === 'wallet_credit' ? t('refunds.approvedCredit') : t('refunds.approvedGateway')}</p>
          `}
          ${latest.status === 'rejected' && latest.decision_note && html`<p class="mcsh-bl-request-note">${latest.decision_note}</p>`}
          ${latest.status === 'failed' && html`<p>${t('refunds.failedNote')}</p>`}
          ${latest.status === 'pending' && html`
            <button type="button" class="mcsh-bl-btn mcsh-bl-btn--sm" disabled=${busy} onClick=${withdraw}>${t('refunds.withdraw')}</button>
          `}
        </div>
      `}
      <p>${t('bill.help.body')}</p>
      <div class="mcsh-bl-help-links">
        <a class="mcsh-bl-link" href=${href} onClick=${go(href)}><${Icon} name="message-square" size=${13} />${t('bill.help.ticket')}</a>
        <a class="mcsh-bl-link" href="/refund-policy" onClick=${go('/refund-policy')}>${t('bill.help.policy')}</a>
      </div>
    </section>
  `;
}

export function InvoiceDetailPage({ invoiceId }) {
  const t = useT('account');
  const tp = useT('payment');
  const read = useMemo(() => invoiceRead(invoiceId), [invoiceId]);
  const invoiceRes = useResource(read.key, read.load, { words: (err) => formatApiError(err) || 'failed' });
  const creditRes = useResource(CREDIT.key, CREDIT.load, { words: () => 'failed' });
  // `BilledTo` reads the same answer; asked here, the document draws with it.
  const billingRes = useResource(BILLING.key, BILLING.load, { words: () => 'failed' });
  const services = useServices({ poll: false });
  const invoice = invoiceRes.data;
  const setInvoice = invoiceRes.setData;
  const error = invoice ? '' : invoiceRes.error;
  const credit = creditRes.data || (creditRes.error ? NO_CREDIT : null);
  const [paidWith, setPaidWith] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);
  const [payError, setPayError] = useState('');
  const [walletGaveUp, setWalletGaveUp] = useState(false);
  // What a bank, a wallet app or 3-D Secure sent the customer back with: `{ tone, text }`.
  const [returnNotice, setReturnNotice] = useState(null);
  const settled = useRef(false);
  // A paid or cancelled invoice has no pay panel, so it does not wait for the wallet.
  const needsWallet = Boolean(invoice) && invoiceStatus(invoice) === 'unpaid';
  const billingKnown = billingRes.data != null || Boolean(billingRes.error);
  // What the alert says about an open invoice depends on whether its services have started.
  const servicesKnown = services.items != null || Boolean(services.error);
  const holding = Boolean(invoice) && ((needsWallet && (credit == null || !servicesKnown)) || !billingKnown);

  useEffect(() => {
    if (!holding) return undefined;
    const timer = setTimeout(() => setWalletGaveUp(true), WALLET_WAIT_MS);
    return () => clearTimeout(timer);
  }, [holding]);

  async function loadInvoice() {
    const data = await api.get(`portal/invoices/${invoiceId}`);
    setInvoice(data);
    // A settled invoice is what turns "Waiting for payment" into a server
    // being built. Every route to paid (the redirect back, the embedded form,
    // wallet credit, a saved card) comes through here, so this is the one
    // place that has to tell the shared list, and it fires once rather than on
    // every later poll of an invoice that is already paid.
    if (invoiceStatus(data) === 'paid') afterPaid(settled);
    return data;
  }

  async function loadCredit() {
    await creditRes.reload();
  }

  useEffect(() => {
    setPayError('');
    setPaidWith('');
    settled.current = false;
  }, [invoiceId]);

  // The return from a payment page says `paid=1` until the effect below clears it.
  const returned = useRef(false);
  const tagged = useRef({ purchase: '' });
  useEffect(() => {
    try {
      returned.current = new URLSearchParams(window.location.search).get('paid') === '1';
    } catch {
      returned.current = false;
    }
  }, [invoiceId]);
  const invoiceState = invoice ? invoiceStatus(invoice) : '';
  useEffect(() => {
    if (!invoice) return;
    if (invoiceState === 'unpaid') noteUnpaid(invoice);
    if (invoiceState === 'paid' && tagged.current.purchase !== String(invoice.id)) {
      tagged.current.purchase = String(invoice.id);
      purchase(invoice, { returned: returned.current, email: peek(ME.key)?.data?.email });
    }
  }, [invoice?.id, invoiceState]);

  useEffect(() => {
    if (isCancelledReturn()) {
      setPayError(t('invoiceDetail.cancelled'));
      clearPaymentQuery();
    }
    if (isBarePaidReturn()) {
      (async () => {
        try {
          let inv = await loadInvoice();
          for (let i = 0; i < 8 && inv && invoiceStatus(inv) !== 'paid'; i += 1) {
            await new Promise((r) => setTimeout(r, 600));
            inv = await loadInvoice();
          }
          if (inv && invoiceStatus(inv) !== 'paid') {
            try {
              const session = await api.get(`portal/invoices/${invoiceId}/checkout-session`);
              if (session && session.paypal_order_id && session.gateway_name) {
                await api.post(
                  `portal/invoices/${invoiceId}/paypal-capture`
                  + `?order_id=${encodeURIComponent(session.paypal_order_id)}`
                  + `&gateway_name=${encodeURIComponent(session.gateway_name)}`
                  + `&currency=${encodeURIComponent(session.currency || getCode())}`,
                  {},
                );
                inv = await loadInvoice();
              }
            } catch { /* webhook may still land */ }
          }
          setInvoice(inv);
        } finally {
          clearPaymentQuery();
        }
      })();
    }
  }, [invoiceId]);

  // A payment that left the page comes back with `payment_intent` and
  // `redirect_status` in the address. The webhook is what settles the invoice:
  // this asks our API how the payment stands, says it plainly, and keeps
  // looking while a bank debit is still on its way.
  useEffect(() => {
    const back = readRedirectReturn();
    if (!back || back.kind !== 'payment' || back.topup) return undefined;
    let alive = true;
    stripReturnParams();
    const paidNow = (inv) => !!inv && invoiceStatus(inv) === 'paid';
    const show = (tone, text) => { if (alive) setReturnNotice({ tone, text }); };
    const look = async () => {
      const inv = await loadInvoice();
      if (alive) setInvoice(inv);
      return paidNow(inv);
    };
    (async () => {
      if (back.outcome === 'failed') {
        show('bad', tp('status.failed'));
        return;
      }
      show('wait', tp('status.checking'));
      let gateway = gatewayFor(back.id);
      if (!gateway) {
        try {
          const config = await api.get('portal/payment-config', { query: { currency: getCode(), card_adapters: 'stripe,square' } });
          const account = ((config && config.accounts) || []).find((a) => a.adapter === 'stripe' || String(a.name || '').startsWith('stripe'));
          gateway = account ? account.name : '';
        } catch { /* the poll below still finds a payment the webhook settled */ }
      }
      const outcome = gateway
        ? await confirmedState(
          () => api.post(`portal/invoices/${invoiceId}/confirm-payment`, null, {
            query: { gateway_name: gateway, payment_intent_id: back.id },
          }),
          formatApiError,
        )
        : { state: 'processing', message: '' };
      if (outcome.state === 'failed') {
        show('bad', outcome.actionNeeded ? tp('status.actionNeeded') : (outcome.message || tp('status.failed')));
        return;
      }
      let paidInvoice = false;
      try { paidInvoice = await look(); } catch { /* the poll below tries again */ }
      if (!paidInvoice && outcome.state === 'paid') {
        paidInvoice = await pollUntil(look, { tries: 6, wait: 1500, alive: () => alive });
      }
      if (paidInvoice) {
        show('ok', tp('status.paidInvoice'));
        return;
      }
      show('wait', outcome.message || tp('status.onItsWay'));
      const later = await pollUntil(look, { tries: 10, wait: 3000, alive: () => alive });
      if (later) show('ok', tp('status.paidInvoice'));
    })();
    return () => { alive = false; };
  }, [invoiceId]);

  useEffect(() => onVisibility(() => {
    if (!invoiceId) return;
    loadInvoice().then(setInvoice).catch(() => {});
  }), [invoiceId]);

  async function downloadPdf() {
    if (pdfBusy || !invoice) return;
    setPdfBusy(true);
    try {
      await downloadInvoicePdf(invoice);
    } catch (err) {
      showToast(formatApiError(err) || t('bill.pdfFailed'), 'error');
    } finally {
      setPdfBusy(false);
    }
  }

  if (error) {
    return html`
      <div class="mcsh-bl">
        <div class="mcsh-wrap mcsh-acct-wrap">
          <${BackLink} href="/account/invoices" label=${t('invoiceDetail.backToInvoices')} />
          <p class="mcsh-invd-error">${error}</p>
        </div>
      </div>
    `;
  }
  if (!invoice || (holding && !walletGaveUp)) return html`<${InvoiceSkeleton} t=${t} />`;

  const status = invoiceStatus(invoice);
  const unpaid = status === 'unpaid';
  const paid = status === 'paid';
  const number = invoiceNumber(invoice);
  // A new order: nothing on it has started, so it reads as due now.
  const starts = startsService(invoice, services.items) === true;
  const serviceId = invoiceServiceId(invoice);
  const ipCheckout = readIpCheckout(invoice.id);
  // An IP ordered from a server's Network tab goes back to that tab, where it
  // is attached by the time the invoice is paid; otherwise to the address on
  // the Networking tab.
  const ipHref = ipCheckout?.returnTo
    || (ipCheckout?.platformServiceId
      ? `/servers?tab=networking&ip=${ipCheckout.platformServiceId}`
      : null);
  const ipLabel = ipCheckout?.returnTo ? t('ips.backToServerNetwork') : t('ips.openIp');

  return html`
    <div class="mcsh-bl" key="page">
      <div class="mcsh-wrap mcsh-acct-wrap">
        <${BackLink} href="/account/invoices" label=${t('invoiceDetail.backToInvoices')} />
        <header class="mcsh-bl-head">
          <div>
            <h1 class="mcsh-bl-title">${t('bill.doc.title', { number })}</h1>
            <p class="mcsh-bl-sub">
              <${StateText} t=${t} invoice=${invoice} badge=${true} starts=${starts} />
              <span>${t('bill.doc.issuedOn', { date: shortDate(invoice.created_at) })}</span>
              ${ipHref
                ? html`<a class="mcsh-bl-link" href=${ipHref} onClick=${go(ipHref)}>${ipLabel}</a>`
                : serviceId && html`
                  <a class="mcsh-bl-link" href=${`/account/subscriptions/${serviceId}`} onClick=${go(`/account/subscriptions/${serviceId}`)}>
                    ${t('bill.doc.subscriptionLink', { id: serviceId })}
                  </a>
                `}
            </p>
          </div>
          <div class="mcsh-bl-actions">
            <button type="button" class="mcsh-bl-btn" disabled=${pdfBusy} onClick=${downloadPdf}>
              <${Icon} name=${pdfBusy ? 'loader' : 'download'} size=${14} />
              ${pdfBusy ? t('bill.doc.downloading') : t('bill.doc.pdf')}
            </button>
          </div>
        </header>

        ${returnNotice && html`
          <p
            class=${`mcsh-pay-return mcsh-pay-return--${returnNotice.tone}`}
            role=${returnNotice.tone === 'bad' ? 'alert' : 'status'}
          >${returnNotice.text}</p>
        `}
        ${payError && html`<p class="mcsh-invd-error" role="alert">${payError}</p>`}
        <${InvoiceAlert} t=${t} invoice=${invoice} starts=${starts} />

        <div class="mcsh-bl-invoice-grid">
          <${InvoiceDocument} t=${t} invoice=${invoice} />
          <aside class="mcsh-bl-side">
            <div class="mcsh-bl-side-top">
              ${unpaid && html`
                <${InvoicePay}
                  invoice=${invoice}
                  credit=${credit}
                  loadInvoice=${loadInvoice}
                  loadCredit=${loadCredit}
                  onPaidWith=${setPaidWith}
                  starts=${starts}
                />
              `}
              ${!unpaid && html`
                <${Receipt}
                  t=${t}
                  invoice=${invoice}
                  paidWith=${paidWith}
                  ipHref=${paid ? ipHref : null}
                  ipLabel=${ipLabel}
                  onPdf=${downloadPdf}
                  pdfBusy=${pdfBusy}
                />
              `}
              ${paid && html`
                <${HeardAbout}
                  key=${invoice.invoice_number}
                  invoiceId=${invoice.id}
                  invoiceNumber=${invoice.invoice_number}
                  paidAt=${invoice.paid_at}
                  createdAt=${invoice.created_at}
                />
              `}
            </div>
            <div class="mcsh-bl-side-end">
              <${BillingHelp} t=${t} invoice=${invoice} />
            </div>
          </aside>
        </div>
      </div>
    </div>
  `;
}
