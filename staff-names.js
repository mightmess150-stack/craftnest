/**
 * How the console names a customer. Its own module so the list of customers
 * does not load the row builders in `staff-columns.js` for one function.
 */

/** The customer's name for a title: the API's `display_name`; composed here only for a payload without one. */
export function displayName(c) {
  if (!c) return '';
  if (c.display_name) return c.display_name;
  const full = [c.first_name, c.last_name].filter(Boolean).join(' ').trim();
  return (c.name && c.name !== c.email ? c.name : full) || c.email || `#${c.id}`;
}
