/**
 * Mapping from Coritan org-portal payloads onto the live MCServerHost
 * account page. The live site talks cents and `unpaid`; we talk dollars
 * and `unpaid` / `overdue`. Free servers and shared (subuser) rows are
 * not subscriptions, so they belong on `/servers`.
 */
import { shortDate } from './format.js';
import { isFreeServer } from './sleep-policy.js';
import { isExternalServer } from './service-state.js';

const OPEN_INVOICE = new Set(['unpaid', 'overdue', 'open', 'pending']);

export function asList(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.subscriptions)) return data.subscriptions;
  return [];
}

/** What the live page interpolates into "Welcome back, {{username}}". */
export function displayName(user) {
  if (!user) return '';
  const handle = String(user.chat_handle || user.username || '').trim();
  if (handle) return handle;
  const first = String(user.first_name || '').trim();
  if (first) return first;
  const email = String(user.email || '');
  return email.includes('@') ? email.split('@')[0] : '';
}

export function invoiceStatus(invoice) {
  const raw = String(invoice?.status || '').toLowerCase();
  if (OPEN_INVOICE.has(raw)) return 'unpaid';
  if (raw === 'canceled') return 'cancelled';
  return raw || 'unpaid';
}

export function isUnpaidInvoice(invoice) {
  return invoiceStatus(invoice) === 'unpaid';
}

export function isListedInvoice(invoice) {
  return invoiceStatus(invoice) !== 'cancelled';
}

export function invoiceAmount(invoice) {
  if (invoice?.total_cents != null && invoice.total_cents !== '') {
    return Number(invoice.total_cents) / 100;
  }
  const remaining = invoice?.amount_remaining;
  if (remaining != null && remaining !== '' && invoiceStatus(invoice) === 'unpaid') {
    return Number(remaining) || 0;
  }
  return Number(invoice?.total ?? invoice?.amount ?? 0) || 0;
}

export function creditDollars(credit, user) {
  const fromCredit = credit?.balance ?? credit?.balance_usd ?? credit?.credit_balance;
  if (fromCredit != null && fromCredit !== '') return Number(fromCredit) || 0;
  if (user?.credit_balance != null && user.credit_balance !== '') {
    return Number(user.credit_balance) || 0;
  }
  // Live stored `user.balance` in cents.
  if (user?.balance != null && user.balance !== '') return Number(user.balance) / 100 || 0;
  return 0;
}

export function serviceStatus(service) {
  const raw = String(service?.status || '').toLowerCase();
  if (service?.awaiting_payment && (raw === 'pending' || raw === 'active')) return 'unpaid';
  if (raw === 'pending_termination' || raw === 'canceled') return 'cancelled';
  return raw;
}

export function isSubscription(service) {
  if (!service || service.is_owner === false) return false;
  const status = serviceStatus(service);
  if (status === 'cancelled' || status === 'terminated') return false;
  if (isFreeServer(service)) return false;
  const slug = String(service.product_slug || service.product?.slug || '').toLowerCase();
  if (slug.includes('free') || slug.endsWith('-free')) return false;
  return true;
}

export function isActiveSubscription(service) {
  return isSubscription(service) && serviceStatus(service) === 'active';
}

export function ramGb(service) {
  const meta = service?.product?.metadata || {};
  if (meta.ram_gb != null && meta.ram_gb !== '') return Number(meta.ram_gb) || 0;
  if (service?.ram_gb != null && service.ram_gb !== '') return Number(service.ram_gb) || 0;
  const mb = Number(
    service?.resource?.detail?.memory_mb
    ?? service?.memory
    ?? service?.config?.memory_mb
    ?? 0,
  );
  if (mb > 0) return Math.round(mb / 1024);
  return 0;
}

export function isExternalService(service) {
  if (isExternalServer(service)) return true;
  const slug = String(
    service?.product_slug || service?.product?.slug || service?.module_name || '',
  ).toLowerCase();
  if (slug.includes('external')) return true;
  return ramGb(service) === 0 && !isFreeServer(service);
}

export function billingCycle(service) {
  const raw = String(
    service?.billing_cycle || service?.pricing?.billing_cycle || 'monthly',
  ).toLowerCase();
  if (raw === 'annually' || raw === 'annual' || raw === 'year') return 'yearly';
  if (raw === 'quarter' || raw === 'qtr') return 'quarterly';
  if (raw === 'week' || raw === 'wk') return 'weekly';
  if (raw === 'month' || raw === 'mo') return 'monthly';
  return raw;
}

export function cyclePrice(service) {
  const n = Number(service?.amount ?? service?.pricing?.price ?? service?.monthly_price ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Monthly equivalent in dollars. Inverse of the live page's cycle markup
 * (`weekly = monthly/4 * 1.25`, quarterly −12.5%, yearly −25%).
 */
export function monthlyEquivalent(service) {
  const price = cyclePrice(service);
  switch (billingCycle(service)) {
    case 'weekly':
      return (price / 1.25) * 4;
    case 'quarterly':
      return price / (0.875 * 3);
    case 'yearly':
      return price / (0.75 * 12);
    default:
      return price;
  }
}

export function cyclePerLabelKey(cycle) {
  switch (billingCycle({ billing_cycle: cycle })) {
    case 'weekly':
      return 'subscriptions.perWeek';
    case 'quarterly':
      return 'subscriptions.perQuarter';
    case 'yearly':
      return 'subscriptions.perYear';
    case 'semi_annually':
      return 'subscriptions.perSixMonths';
    case 'biennially':
      return 'subscriptions.perTwoYears';
    case 'daily':
      return 'subscriptions.perDay';
    case 'hourly':
      return 'subscriptions.perHour';
    default:
      return 'subscriptions.perMonth';
  }
}

/** An invoice or refund date in the page's language, read as UTC like every other date the panel shows. */
export function invoiceDate(value) {
  return value ? shortDate(value) : '';
}

export function serverIdOf(service) {
  return service?.platform_service_id ?? service?.id;
}

export function statusTone(status) {
  switch (String(status || '').toLowerCase()) {
    case 'active':
    case 'paid':
      return 'ok';
    case 'suspended':
    case 'pending':
      return 'warn';
    case 'unpaid':
      return 'info';
    case 'terminated':
    case 'cancelled':
      return 'bad';
    default:
      return 'muted';
  }
}
