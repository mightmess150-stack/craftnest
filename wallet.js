/**
 * One wallet top-up: bounds and the reason an amount is refused.
 *
 * Mirrors `TOPUP_MIN_USD` / `TOPUP_MAX_USD` in `app/services/credit_topup.py`
 * so the form says no to the same amounts the API does, and says why. One
 * boolean used to show "Enter an amount to continue" for empty, negative and
 * a-million-dollars alike.
 */
export const TOPUP_MIN_USD = 5;
export const TOPUP_MAX_USD = 10000;

/** `null` when the amount is fine, otherwise a translation key under `wallet.`. */
export function topupProblem(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return 'amountMissing';
  const n = Number(text);
  if (!Number.isFinite(n)) return 'amountInvalid';
  if (n <= 0) return 'amountZero';
  if (n < TOPUP_MIN_USD) return 'amountBelowMin';
  if (n > TOPUP_MAX_USD) return 'amountAboveMax';
  return null;
}
