/**
 * Preferences the staff console keeps per browser. Today that is the density
 * of its tables: `comfortable` (the default) or `compact`, which trims the
 * padding of a table cell. The choice sets `data-density` on the console's
 * root (`.mcsh-staff`) and on `<html>`, where the stylesheet reads it, and is
 * remembered in localStorage.
 */
import { useEffect, useState } from '../vendor/hooks.mjs';

export const DENSITIES = ['comfortable', 'compact'];
export const DENSITY_KEY = '_mcsh_staff_density';

const listeners = new Set();

export function getDensity() {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(DENSITY_KEY);
    return DENSITIES.includes(raw) ? raw : 'comfortable';
  } catch {
    return 'comfortable';
  }
}

/** Put the density on the console's root and on `<html>`. A page without the console on it changes only `<html>`. */
export function applyDensity(density = getDensity()) {
  if (typeof document === 'undefined') return;
  const value = DENSITIES.includes(density) ? density : 'comfortable';
  try {
    document.documentElement?.setAttribute?.('data-density', value);
    document.querySelector?.('.mcsh-staff')?.setAttribute('data-density', value);
  } catch { /* a document without attributes */ }
}

export function setDensity(next) {
  if (!DENSITIES.includes(next)) return;
  try { localStorage.setItem(DENSITY_KEY, next); } catch { /* private mode */ }
  applyDensity(next);
  for (const fn of listeners) fn(next);
}

/**
 * `[density, setDensity]`. Mounting it applies the remembered density, so the
 * shell calls it once at its top and every page under it follows.
 */
export function useDensity() {
  const [density, set] = useState(getDensity);
  useEffect(() => {
    applyDensity(getDensity());
    listeners.add(set);
    return () => listeners.delete(set);
  }, []);
  return [density, setDensity];
}

// The page carries the choice from the first staff module that loads, before the shell has drawn its root.
applyDensity();
