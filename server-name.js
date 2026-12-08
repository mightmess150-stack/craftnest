/**
 * The storefront's copy of `app/modules/container/servers/names.py`.
 *
 * Same bounds and the same character set, so the rename box and the checkout
 * refuse a name before the request does, with the reason. Kept as a
 * translation key so the copy lives with the rest of the panel's strings.
 */
export const SERVER_NAME_MIN = 2;
export const SERVER_NAME_MAX = 48;

// \p{L}\p{N}_ is what Python's `\w` matches in unicode mode.
const ALLOWED = /^[\p{L}\p{N}_ \-.'!&()\[\],:+]+$/u;
const CONTROL = /[\p{C}]/u;

export function normalizeServerName(raw) {
  return String(raw ?? '').trim().split(/\s+/).filter(Boolean).join(' ');
}

/** `null` when the name is fine, otherwise a key under `server.nameRule.`. */
export function serverNameProblem(raw) {
  const name = normalizeServerName(raw);
  if (CONTROL.test(name)) return 'control';
  if (name.length < SERVER_NAME_MIN) return 'tooShort';
  if (name.length > SERVER_NAME_MAX) return 'tooLong';
  if (!ALLOWED.test(name)) return 'characters';
  if (!/[\p{L}\p{N}]/u.test(name)) return 'needsLetter';
  return null;
}
