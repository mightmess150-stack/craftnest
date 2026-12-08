/**
 * Profile helpers for the MCServerHost account settings page.
 *
 * Live MCSH users have `name_first` / `name_last`, a `username`, a `uuid` and
 * `root_admin`. Coritan org customers have `first_name` / `last_name`, an
 * optional `chat_handle`, `has_password` and `email_verified`, and no admin
 * flag. These functions are the only place that translation happens.
 */

export function asList(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.connections)) return data.connections;
  return [];
}

export function displayUsername(user) {
  return user?.username || user?.chat_handle || '';
}

export function firstName(user) {
  return user?.first_name || user?.name_first || '';
}

export function lastName(user) {
  return user?.last_name || user?.name_last || '';
}

export function isVerified(user) {
  return Boolean(user?.email_verified ?? user?.is_verified);
}

export function hasPassword(user) {
  return user?.has_password !== false;
}

export function isAdmin(user) {
  return Boolean(user?.root_admin);
}

export function connectionFor(connections, provider) {
  return (connections || []).find((row) => row && row.provider === provider) || null;
}
