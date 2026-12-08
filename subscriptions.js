/**
 * Subscription helpers for the MCServerHost account area.
 *
 * Live MCSH subscriptions speak cents (`monthly_price_cents`), integer RAM,
 * and a five-way status (active / unpaid / suspended / cancelled / terminated).
 * Coritan's org portal speaks dollars (`amount` is the cycle price), product
 * metadata for RAM / disk / vCPU, and adds `pending` / `awaiting_payment` /
 * `pending_termination` / `failed` for the same states. These functions are
 * the only place that translation happens, so the title, the pill and the
 * change-plan slider cannot disagree about what the service is.
 */

import { parseDate } from './format.js';
import { serverUuidOf } from './server-ref.js';
import { isFreeServer } from './server-power.js';
import { billingCycleKey, isStandaloneService, standaloneMonthly } from './priority-support.js';
import { isServerAddonService } from './server-addons.js';

export function asList(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.items)) return data.items;
  return [];
}

/** The billing cycle word the labels key on, with `one_time` kept apart from monthly. */
export function cycleKey(cycle) {
  return billingCycleKey(cycle);
}

/** Display status. Live's unpaid badge is labelled Pending. */
export function subscriptionStatus(service) {
  const raw = String(service?.status || '');
  const leaf = raw.includes('.') ? raw.split('.').pop() : raw;
  const status = leaf.toLowerCase();
  if (status === 'active') return 'active';
  if (status === 'pending' || status === 'unpaid' || service?.awaiting_payment) return 'unpaid';
  if (status === 'suspended') return 'suspended';
  if (status === 'cancelled' || status === 'canceled' || status === 'pending_termination') {
    return 'cancelled';
  }
  if (status === 'terminated' || status === 'failed') return 'terminated';
  return status || 'cancelled';
}

export function isActive(service) {
  return subscriptionStatus(service) === 'active';
}

/** A floating IP add-on rather than a server. */
export function isIpService(service) {
  return String(service?.module_name || '').toLowerCase() === 'ip';
}

/**
 * Whether the subscription page may offer Cancel. A free server has no
 * subscription to cancel, nothing to refund and no plan to drop to, so the
 * customer deletes it from its dashboard instead, with the retention copy.
 */
export function canCancel(service) {
  if (isFreeServer(service)) return false;
  const status = subscriptionStatus(service);
  return status === 'active' || status === 'unpaid' || status === 'suspended';
}

function num(...candidates) {
  for (const value of candidates) {
    if (value == null || value === '') continue;
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

export function ramGb(service) {
  const meta = service?.product?.metadata || {};
  const fromMeta = num(meta.ram_gb, service?.ram_gb);
  if (fromMeta != null) return fromMeta;
  const mb = num(service?.resource?.detail?.memory_mb, service?.memory_mb, service?.memory);
  if (mb != null) return mb / 1024;
  return 0;
}

export function storageGb(service) {
  const meta = service?.product?.metadata || {};
  const fromMeta = num(meta.disk_gb, service?.storage_gb);
  if (fromMeta != null) return fromMeta;
  const mb = num(service?.resource?.detail?.disk_mb, service?.disk_mb);
  if (mb != null) return mb / 1024;
  return 0;
}

export function vcpuCount(service) {
  const meta = service?.product?.metadata || {};
  return num(meta.vcpu, service?.vcpu_count, service?.vcpu) || 0;
}

/** Cycle price in dollars. Coritan `amount` is already per-cycle. */
export function cycleAmount(service) {
  const dollars = num(service?.amount, service?.pricing?.price, service?.monthly_price);
  if (dollars != null) return dollars;
  const cents = num(service?.monthly_price_cents);
  if (cents != null) return cycleFromMonthlyCents(cents, service?.billing_cycle);
  return 0;
}

/** Live's `A()`, which turns monthly cents into dollars per cycle. */
export function cycleFromMonthlyCents(cents, cycle) {
  const monthly = Number(cents) / 100;
  if (!Number.isFinite(monthly)) return 0;
  switch (cycleKey(cycle)) {
    case 'weekly':
      return (monthly / 4) * 1.25;
    case 'quarterly':
      return monthly * 0.875 * 3;
    case 'yearly':
      return monthly * 0.75 * 12;
    default:
      return monthly;
  }
}

/** Inverse of live's `A()` so the monthly-equivalent row stays honest. */
export function monthlyEquivalent(service) {
  if (isStandaloneService(service) || isServerAddonService(service)) return standaloneMonthly(service);
  const cents = num(service?.monthly_price_cents);
  if (cents != null) return cents / 100;
  const cycle = cycleAmount(service);
  switch (cycleKey(service?.billing_cycle)) {
    case 'weekly':
      return (cycle / 1.25) * 4;
    case 'quarterly':
      return cycle / 3 / 0.875;
    case 'yearly':
      return cycle / 12 / 0.75;
    default:
      return cycle;
  }
}

export function daysUntil(value) {
  const date = parseDate(value);
  if (!date) return null;
  return Math.max(0, Math.ceil((date.getTime() - Date.now()) / 86400000));
}

export function nextDue(service) {
  return service?.next_due_date
    || service?.next_billing_date
    || service?.next_due_at
    || service?.renews_at
    || null;
}

export function activatedAt(service) {
  return service?.provisioned_at || service?.activated_at || null;
}

/** The panel UUID only. A billing id does not identify a server. */
export function panelUuid(service) {
  return serverUuidOf(service);
}

export function invoiceBelongsTo(invoice, serviceId) {
  const id = Number(serviceId);
  if (!Number.isFinite(id)) return false;
  if (invoice?.subscription_id != null && Number(invoice.subscription_id) === id) return true;
  const items = invoice?.items || invoice?.lines || [];
  return items.some((item) => item && Number(item.org_service_id) === id);
}

export function invoiceStatus(invoice) {
  const raw = String(invoice?.status || '');
  const leaf = raw.includes('.') ? raw.split('.').pop() : raw;
  const status = leaf.toLowerCase();
  if (status === 'paid') return 'paid';
  if (status === 'cancelled' || status === 'canceled' || status === 'void') return 'cancelled';
  if (status === 'refunded') return 'refunded';
  if (status === 'unpaid' || status === 'overdue' || status === 'open' || status === 'pending') {
    return 'unpaid';
  }
  return status || 'unpaid';
}

export function invoiceAmount(invoice) {
  const dollars = num(invoice?.total, invoice?.amount);
  if (dollars != null) return dollars;
  const cents = num(invoice?.total_cents);
  return cents != null ? cents / 100 : 0;
}

export function invoiceNumber(invoice) {
  if (invoice?.invoice_number) return String(invoice.invoice_number);
  if (invoice?.id != null) return String(invoice.id);
  return '';
}

export function planRamGb(plan) {
  const fromGb = num(plan?.ram_gb);
  if (fromGb != null) return fromGb;
  const mb = num(plan?.ram_mb);
  return mb != null ? mb / 1024 : 0;
}

export function planStorageGb(plan) {
  const fromGb = num(plan?.storage_gb, plan?.disk_gb);
  if (fromGb != null) return fromGb;
  const mb = num(plan?.disk_mb);
  return mb != null ? mb / 1024 : 0;
}

export function planVcpu(plan) {
  return num(plan?.vcpu, plan?.vcpu_count) || 0;
}

export function planPricingId(plan) {
  return plan?.id ?? plan?.org_pricing_id ?? null;
}

export function sortPlans(plans) {
  return [...plans].sort(
    (a, b) => planRamGb(a) - planRamGb(b) || Number(a.price || 0) - Number(b.price || 0),
  );
}

export function formatRamLabel(ram) {
  const n = Number(ram);
  if (!Number.isFinite(n)) return '0';
  if (Number.isInteger(n)) return String(n);
  return String(n).replace(/\.0$/, '');
}
