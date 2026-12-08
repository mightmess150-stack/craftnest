/**
 * The billing period store. Card amounts come from the catalog row via
 * `periodPrice`; `priceLabel` is only the fallback when that row is missing.
 * Save chips are derived from the two rows, not hardcoded here.
 *
 * The catalogue is in US dollars. Text for a price goes through the display
 * currency (`lib/display-currency.js`); `periodDollars` is the dollar figure
 * for a sum or an analytics value.
 */
import { useEffect, useState } from '../vendor/hooks.mjs';
import { formatPrimary } from './display-currency.js';
import { money } from './format.js';
import { useT } from './i18n.js';

const tc = useT('common');

/**
 * `label` is looked up each time it is read, in the page's language, so a
 * language change shows without anything here being rebuilt.
 */
export const PERIODS = [
  { value: 'weekly', get label() { return tc('billing.period.weekly'); } },
  { value: 'monthly', get label() { return tc('billing.period.monthly'); } },
  { value: 'quarterly', get label() { return tc('billing.period.quarterly'); } },
  { value: 'yearly', get label() { return tc('billing.period.yearly'); } },
];

const STORAGE_KEY = 'mcsh_billing_period';

let _period = 'monthly';
try {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved && PERIODS.some((p) => p.value === saved)) _period = saved;
} catch {
  /* In private mode the default stands. */
}

const listeners = new Set();

export function billingPeriod() {
  return _period;
}

export function setBillingPeriod(value) {
  if (!PERIODS.some((p) => p.value === value) || value === _period) return;
  _period = value;
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch {
    /* ignore */
  }
  for (const fn of listeners) fn(value);
}

/** Subscribe a component to the toggle so every card repriced together. */
export function usePriceStore() {
  const [value, setValue] = useState(_period);
  useEffect(() => {
    listeners.add(setValue);
    return () => listeners.delete(setValue);
  }, []);
  return { billingPeriod: value, setBillingPeriod };
}

/** Monthly cents to the cents charged for the selected period. */
export function periodCents(monthlyCents, period) {
  const cents = Number(monthlyCents) || 0;
  switch (period) {
    case 'weekly':
      return (cents * 1.25) / 4;
    case 'quarterly':
      return cents * 0.875 * 3;
    case 'yearly':
      return cents * 0.75 * 12;
    default:
      return cents;
  }
}

/** US dollars for the period, to the cent: `4.99`. */
export function periodDollars(monthlyCents, period) {
  return Number((periodCents(monthlyCents, period) / 100).toFixed(2));
}

/** The period's price from monthly cents, as text in the display currency. */
export function priceLabel(monthlyCents, period) {
  return formatPrimary(periodDollars(monthlyCents, period));
}

/**
 * A catalogue pricing row as text. Dollars go through the display currency; a
 * row in any other currency has no rate to convert by and prints as it is.
 */
export function rowPrice(row) {
  const amount = Number(row?.price);
  if (row?.price == null || !Number.isFinite(amount)) return '—';
  const code = String(row.currency || 'USD').toUpperCase();
  return code === 'USD' ? formatPrimary(amount) : money(amount, code);
}

/** The `billing` namespace key for the period suffix. */
export function periodKey(period) {
  return { weekly: 'week', monthly: 'month', quarterly: 'quarter', yearly: 'year' }[period] || 'month';
}
