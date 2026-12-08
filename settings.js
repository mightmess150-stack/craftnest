/**
 * Shape helpers for the Server Settings tab.
 *
 * The join address is a subdomain on a brand-specific base domain, never a
 * hardcoded hostname. Listing visibility is the inverse of `published`.
 */

// Mirrors SUBDOMAIN_RE in app/gameproxy/names.py: one DNS label, 3–28 chars,
// hyphens inside but not at either end.
const SUBDOMAIN_RE = /^(?=.{3,28}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export function splitFqdn(fqdn) {
  const host = String(fqdn || '')
    .trim()
    .toLowerCase()
    .replace(/\.$/, '');
  if (!host.includes('.')) return { subdomain: host, base_domain: '' };
  const cut = host.indexOf('.');
  return { subdomain: host.slice(0, cut), base_domain: host.slice(cut + 1) };
}

export function hostedParts(server) {
  const sub = String(server?.subdomain || '')
    .trim()
    .toLowerCase();
  const base = String(server?.base_domain || '')
    .trim()
    .toLowerCase()
    .replace(/^\./, '')
    .replace(/\.$/, '');
  const join = String(server?.join_address || '')
    .trim()
    .toLowerCase()
    .replace(/\.$/, '');
  if (sub && base) {
    return { subdomain: sub, base_domain: base, fqdn: `${sub}.${base}` };
  }
  if (join) {
    const parsed = splitFqdn(join);
    return {
      subdomain: sub || parsed.subdomain,
      base_domain: base || parsed.base_domain,
      fqdn: join,
    };
  }
  return { subdomain: sub, base_domain: base, fqdn: '' };
}

export function composeFqdn(subdomain, baseDomain) {
  const sub = normalizeSubdomainInput(subdomain);
  const base = String(baseDomain || '')
    .trim()
    .toLowerCase()
    .replace(/^\./, '');
  if (sub && base) return `${sub}.${base}`;
  return sub || '';
}

export function presentListing(data) {
  const tags = Array.isArray(data?.tags) ? data.tags.map(String) : [];
  const available = Array.isArray(data?.available_tags)
    ? data.available_tags.map(String)
    : [];
  return {
    hidden: data?.hidden !== false && data?.published !== true,
    published: Boolean(data?.published),
    tags,
    available_tags: available,
    max_tags: Number(data?.max_tags) > 0 ? Number(data.max_tags) : 5,
    feature_enabled: data?.feature_enabled !== false,
    join_address: data?.join_address || '',
    display_name: data?.display_name || '',
  };
}

export function presentCustomDomain(data, fallbackTarget) {
  const row = data && typeof data === 'object' ? data : {};
  const domain = row.domain || '';
  const subdomain = row.subdomain || '@';
  return {
    linked: Boolean(row.linked),
    hostname: row.hostname || '',
    domain,
    subdomain,
    probe_hostname: row.probe_hostname || (domain ? probeHostname(domain, subdomain) : ''),
    verified: Boolean(row.verified) || row.verification_status === 'verified',
    verification_status: row.verification_status || null,
    include_in_list: Boolean(row.include_in_list),
    expected_cname_target: row.expected_cname_target || fallbackTarget || '',
    failed_checks: Number(row.failed_checks) || 0,
    fail_threshold: Number(row.fail_threshold) || 0,
    last_checked_at: row.last_checked_at || null,
    last_verified_at: row.last_verified_at || null,
    last_error: row.last_error || null,
    record_written: Boolean(row.record_written),
  };
}

// --- custom domain input, mirroring app/gameproxy/custom_domains.py -----------

export const WILDCARD_PROBE_LABEL = '_coritan-verify';
const ROOT_DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** `normalize_root_domain`: scheme, path, port, trailing dot and a `*.` prefix all go. */
export function normalizeRootDomain(value) {
  let host = String(value || '').trim().toLowerCase().replace(/^https?:\/\//, '');
  host = host.split('/')[0].split(':')[0].replace(/\.+$/, '');
  if (host.startsWith('*.')) host = host.slice(2);
  return host;
}

/** `normalize_label`: empty means the apex; `@` and `*` pass through. */
export function normalizeLabel(value) {
  const label = String(value || '').trim().toLowerCase() || '@';
  if (label === '@' || label === '*') return label;
  return label.replace(/\.+$/, '');
}

export function composeCustomHostname(domain, subdomain) {
  const root = normalizeRootDomain(domain);
  const label = normalizeLabel(subdomain);
  if (!root) return '';
  if (label === '@') return root;
  if (label === '*') return `*.${root}`;
  return `${label}.${root}`;
}

/** The name verification actually looks up; a wildcard cannot be queried literally. */
export function probeHostname(domain, subdomain) {
  const root = normalizeRootDomain(domain);
  const label = normalizeLabel(subdomain);
  if (!root) return '';
  if (label === '*') return `${WILDCARD_PROBE_LABEL}.${root}`;
  return composeCustomHostname(root, label);
}

/**
 * What goes in the provider's "Name" field: `@` for the apex, the bare label
 * otherwise. Never `@.example.com`, which no provider accepts.
 */
export function recordName(subdomain) {
  return normalizeLabel(subdomain);
}

/**
 * `validate_link_parts`, as a message key under `customDomain.*` or null when
 * the input would be accepted.
 */
export function linkProblem(domain, subdomain) {
  const root = normalizeRootDomain(domain);
  const label = normalizeLabel(subdomain);
  if (!root) return 'enterADomain';
  if (!ROOT_DOMAIN_RE.test(root) || !root.includes('.')) return 'enterAValidRootDomain';
  if (label !== '@' && label !== '*' && !LABEL_RE.test(label)) return 'subdomainMustBeLabel';
  const hostname = composeCustomHostname(root, label);
  if (!hostname || hostname.length > 253) return 'enterAValidHostname';
  return null;
}

export function isBrandCustomDomain(root, base) {
  const domain = normalizeRootDomain(root);
  const brand = String(base || '').trim().toLowerCase().replace(/^\./, '').replace(/\.$/, '');
  if (!domain || !brand) return false;
  return domain === brand || domain.endsWith(`.${brand}`);
}

/**
 * The record the customer publishes: type, the Name their provider expects,
 * the full hostname it makes, the target, and the name that gets checked.
 */
export function expectedRecord(domain, subdomain, target) {
  const label = normalizeLabel(subdomain);
  return {
    type: 'CNAME',
    name: recordName(label),
    hostname: composeCustomHostname(domain, label),
    value: String(target || ''),
    probe: probeHostname(domain, label),
    wildcard: label === '*',
    apex: label === '@',
  };
}

export function filterTagSuggestions(available, selected, query) {
  const q = String(query || '').toLowerCase();
  const have = new Set(selected || []);
  return (available || []).filter((tag) => !have.has(tag) && String(tag).toLowerCase().includes(q));
}

export function normalizeSubdomainInput(value) {
  // The backend's normalize_subdomain: spaces, underscores and dots become
  // hyphens, anything else that is not a letter, digit or hyphen is dropped.
  // Hyphens inside are kept exactly as typed (a published my--server has to
  // survive a no-change save); only the ends are trimmed on the server, and
  // not here, or a customer could not type a hyphen in the middle.
  return String(value || '')
    .toLowerCase()
    .replace(/[\s_.]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .slice(0, 28);
}

export function subdomainLooksValid(value) {
  return SUBDOMAIN_RE.test(normalizeSubdomainInput(value));
}

export function isCurrentSubdomain(value, current) {
  return normalizeSubdomainInput(value) === normalizeSubdomainInput(current);
}

// What api.js puts where the server sent no sentence of its own.
const NO_DETAIL = 'request failed';

/**
 * The message key for a join address the API refused.
 *
 * `message` is the API's own sentence: the `detail` of a refused save, or the
 * `reason` of an availability answer. Both come from validate_subdomain in
 * app/gameproxy/names.py and rename_hosted_subdomain in
 * app/gameproxy/subdomain.py, so one mapping gives a cause the same words in
 * both places. `status` is the HTTP status of a refused save. Leave it out for
 * a `reason`.
 *
 * `serverDetail.subdomainFailedDetail` is the last resort for a sentence this
 * mapping does not know. The caller shows `message` inside it, so support can
 * read it in a screenshot.
 */
export function subdomainErrorKey(message, status) {
  const text = String(message || '').trim().toLowerCase();
  const code = Number(status) || 0;
  if (code === 429) return 'serverDetail.subdomainTooManyAttempts';
  if (code === 403) return 'serverDetail.subdomainNotAllowed';
  // A refused name arrives as a reason (no status), a 400 or a 422. Any other
  // status is about something else, whatever words its detail holds.
  if (!code || code === 400 || code === 422) {
    if (text.includes('no join address')) return 'serverDetail.subdomainNoAddress';
    if (text.includes('reserved')) return 'serverDetail.subdomainReserved';
    if (text.includes('only digits')) return 'serverDetail.subdomainDigitsOnly';
    if (text.includes('required')) return 'serverDetail.subdomainRequired';
    if (text.includes('3-28') || text.includes('3 and 28') || text.includes('length')) {
      return 'serverDetail.subdomainLength';
    }
    if (text.includes('taken') || text.includes('in use')) return 'serverDetail.subdomainTaken';
    if (text.includes('format') || text.includes('invalid')) {
      return 'serverDetail.invalidSubdomainFormat';
    }
  }
  if (text && text !== NO_DETAIL) return 'serverDetail.subdomainFailedDetail';
  return 'serverDetail.failedToUpdateSubdomain';
}

/**
 * True when the API said this server has no join address. The server payload
 * always carries `join_address`, and null means there is none to rename. A
 * payload without the field says nothing either way, so this answers false.
 */
export function hasNoJoinAddress(server) {
  return Boolean(server) && server.join_address === null && !hostedParts(server).fqdn;
}
