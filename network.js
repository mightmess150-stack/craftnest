/**
 * Shape helpers for the Network Settings tab.
 *
 * The org portal wraps allocations in `{ items, publish_ip, allocation_limit }`.
 * Live cards title `ip_alias || ip`; we prefer the published float when the
 * raw node IP would be the wrong address to copy.
 */
import { hostPort } from './format.js';
import { isFreeServer } from './server-power.js';

/**
 * Which `ips.*` string to show after a floating IP change, from the API's
 * `publish` block. A game server binds its allocation address, so moving onto
 * (or off) a float rebinds and restarts a running server once the change
 * lands; a template that names no address is live at once; a stopped server
 * picks the address up on next start.
 */
export function publishNoticeKey(publish) {
  if (!publish || typeof publish !== 'object') return '';
  if (publish.restart === 'scheduled' || publish.restart === 'pending') return 'ips.restartScheduled';
  if (publish.reachable_now) return 'ips.appliesNow';
  if (publish.requires_restart === false) return 'ips.appliesOnStart';
  return '';
}

/** Minecraft's own ports: what a client dials when the player types no port. */
export const JAVA_DEFAULT_PORT = 25565;
export const BEDROCK_DEFAULT_PORT = 19132;

/**
 * What the create routes write into `notes` when nobody typed one: "extra"
 * from the panel, the client API and the admin console, "staff" from the
 * staff console. Tags, not notes.
 */
const PLACEHOLDER_NOTES = new Set(['extra', 'staff']);

/**
 * A port's note as the customer should read it: the words someone wrote about
 * it, or '' when the API's `notes` is only a placeholder tag or repeats the
 * purpose the row's pill already names ("Extra port" over "Notes extra").
 */
export function allocationNote(row) {
  const text = String(row?.notes || '').trim();
  if (!text) return '';
  const tag = text.toLowerCase();
  if (PLACEHOLDER_NOTES.has(tag)) return '';
  const purpose = String(row?.purpose || '').trim().toLowerCase();
  const label = String(row?.label || '').trim().toLowerCase();
  if ((purpose && tag === purpose) || (label && tag === label)) return '';
  return text;
}

export function presentAllocation(row, publishIp) {
  if (!row || typeof row !== 'object') return null;
  const ip = String(row.ip || '');
  const alias = String(row.ip_alias || '');
  const published = String(row.publish_ip || publishIp || '');
  const port = Number(row.port) || 0;
  // A row on the server's own floating IP carries that address as its `ip`;
  // a node row carries the shared node address and publishes on the float only
  // while one is attached.
  const dedicated = Boolean(row.dedicated) || Boolean(publishIp && ip && ip === String(publishIp));
  // The legacy overlay (a node port remapped onto 25565 / 19132) only exists
  // on the server's own floating IP; on the shared node address the row's own
  // port is the truth.
  const publishPort = dedicated ? 0 : Number(row.publish_port) || 0;
  const floatAttached = Boolean(publishIp || (row.publish_ip && row.publish_ip !== ip));
  const effectivePort = dedicated
    ? port
    : Number(row.effective_port) || (floatAttached && publishPort ? publishPort : port);
  const displayIp = alias || published || ip;
  return {
    id: row.id,
    ip,
    ip_alias: alias || null,
    publish_ip: published || ip,
    port,
    publish_port: publishPort || null,
    effective_port: effectivePort,
    dedicated,
    is_primary: Boolean(row.is_primary || row.primary),
    notes: allocationNote(row),
    // What the port is for, and whether the platform manages it (Bedrock ports
    // are; they do not count against the limit and are released with their feature).
    purpose: row.purpose || null,
    managed: Boolean(row.managed),
    // Outside the port limit: platform-managed ports, and a port the
    // server's software needs (`software`), which the customer can remove.
    limit_exempt: Boolean(row.limit_exempt),
    created_at: row.created_at,
    address: effectivePort ? hostPort(displayIp, effectivePort) : displayIp,
    rawAddress: port ? hostPort(ip, port) : ip,
  };
}

/** Primary first, then the ports on the server's own IP, then node ports. */
function allocationOrder(a, b) {
  if (a.is_primary !== b.is_primary) return Number(b.is_primary) - Number(a.is_primary);
  if (a.dedicated !== b.dedicated) return Number(b.dedicated) - Number(a.dedicated);
  if (a.managed !== b.managed) return Number(a.managed) - Number(b.managed);
  return (a.effective_port || 0) - (b.effective_port || 0);
}

export function asAllocationList(data) {
  const wrapped = data && !Array.isArray(data);
  const raw = Array.isArray(data)
    ? data
    : Array.isArray(data?.items)
      ? data.items
      : Array.isArray(data?.data)
        ? data.data
        : [];
  const publish = wrapped ? data.publish_ip : null;
  const items = raw
    .map((row) => presentAllocation(row, publish))
    .filter(Boolean)
    .sort(allocationOrder);
  const dedicatedIp = wrapped && data.dedicated_ip && typeof data.dedicated_ip === 'object'
    ? {
      address: String(data.dedicated_ip.address || publish || ''),
      port_min: Number(data.dedicated_ip.port_min) || 1024,
      port_max: Number(data.dedicated_ip.port_max) || 65535,
      reserved_ports: Array.isArray(data.dedicated_ip.reserved_ports)
        ? data.dedicated_ip.reserved_ports.map(Number).filter(Boolean)
        : [],
      limit: Number(data.dedicated_ip.limit) || 0,
      used: Number(data.dedicated_ip.used) || items.filter((r) => r.dedicated).length,
    }
    : null;
  const game = wrapped && data.game && typeof data.game === 'object'
    ? {
      game: data.game.game || null,
      edition: data.game.edition || null,
      default_port: Number(data.game.default_port) || null,
      companion_ports: Array.isArray(data.game.companion_ports)
        ? data.game.companion_ports.map(Number).filter(Boolean)
        : [],
    }
    : null;
  return {
    items,
    publish_ip: publish || null,
    allocation_limit: wrapped ? data.allocation_limit : null,
    allocation_boost: wrapped && Number(data.allocation_boost) > 0 ? Number(data.allocation_boost) : 0,
    allocation_used: wrapped && data.allocation_used != null && Number.isFinite(Number(data.allocation_used))
      ? Number(data.allocation_used)
      : null,
    float_publish_ports: wrapped && Array.isArray(data.float_publish_ports)
      ? data.float_publish_ports.map(Number).filter(Boolean)
      : [],
    dedicated_ip: dedicatedIp,
    game,
  };
}

/**
 * The port players get when they type the address alone: the server's own
 * default from the API (25565 Java, 19132 Bedrock), else Java's.
 */
export function gameDefaultPort(game) {
  return Number(game?.default_port) || JAVA_DEFAULT_PORT;
}

/** 'java' / 'bedrock' for a Minecraft default port, '' for anything else. */
export function defaultPortEdition(port) {
  const n = Number(port);
  if (n === JAVA_DEFAULT_PORT) return 'java';
  if (n === BEDROCK_DEFAULT_PORT) return 'bedrock';
  return '';
}

/**
 * Where players join once the float is attached.
 *
 * The primary allocation is what the process binds and what the brand
 * hostname routes to, so its published port is the one; when that port is the
 * game's own default no port needs typing. A legacy overlay on another row
 * that already answers on the default is honoured the same way.
 */
export function joinTarget(publishIp, items, game) {
  if (!publishIp) return null;
  const rows = Array.isArray(items) ? items : [];
  const defaultPort = gameDefaultPort(game);
  const primary = rows.find((r) => r.is_primary) || null;
  const onDefault = primary && Number(primary.effective_port) === defaultPort
    ? primary
    : rows.find((r) => Number(r.effective_port) === defaultPort) || null;
  const row = onDefault || primary || rows[0] || null;
  const port = row ? Number(row.effective_port || row.port) : 0;
  const noPort = Boolean(row) && port === defaultPort;
  return {
    row,
    port,
    noPort,
    address: !row || noPort ? String(publishIp) : hostPort(publishIp, port),
  };
}

/**
 * Why a port cannot be opened on the server's own IP, as a `network.*` key and
 * its variables, or null when it can. Mirrors the API's rules so the form can
 * say so before the round trip; the API still has the last word.
 */
export function dedicatedPortProblem(raw, dedicatedIp, items) {
  const text = String(raw ?? '').trim();
  const min = Number(dedicatedIp?.port_min) || 1024;
  const max = Number(dedicatedIp?.port_max) || 65535;
  if (!/^\d+$/.test(text)) return { key: 'network.portInvalid', vars: { min, max } };
  const port = Number(text);
  if (port < min || port > max) return { key: 'network.portInvalid', vars: { min, max } };
  if ((dedicatedIp?.reserved_ports || []).includes(port)) {
    return { key: 'network.portReserved', vars: { port } };
  }
  const taken = (Array.isArray(items) ? items : []).some((r) => Number(r.effective_port) === port);
  if (taken) return { key: 'network.portInUse', vars: { port } };
  return null;
}

/** Mirrors `ports.DEFAULT_ALLOCATION_LIMIT`: total ports, primary included. */
export const DEFAULT_ALLOCATION_LIMIT = 5;

/**
 * The cap the create route will enforce. The API now sends the effective
 * number, but an older payload (or a missing field) must not read as
 * "unlimited". That is how the Add button stayed enabled until the server
 * refused the sixth port.
 */
export function allocationCap(limit, server) {
  const n = Number(limit);
  if (Number.isFinite(n) && n > 0) return n;
  if (isFreeServer(server)) return 2;
  return DEFAULT_ALLOCATION_LIMIT;
}

/**
 * Whether a row spends one of the server's limited ports. `limit_exempt` is
 * the API's word; `managed` and `dedicated` still exclude a row from an older
 * payload that predates it.
 */
export function countsAgainstLimit(row) {
  return Boolean(row) && !row.limit_exempt && !row.managed && !row.dedicated;
}

/** Ports in use against the cap: the API's `allocation_used`, else counted. */
export function allocationsUsed(used, items) {
  if (used != null && Number.isFinite(Number(used))) return Number(used);
  return (Array.isArray(items) ? items : []).filter(countsAgainstLimit).length;
}

/**
 * The 409 a release answers on a running bridge-network server: the port is
 * kept until the server restarts, so the panel asks before retrying with
 * `?restart=true`.
 */
export function isRestartRequiredError(err) {
  const detail = err?.detail;
  return err?.status === 409 && Boolean(detail) && typeof detail === 'object' && detail.error === 'restart_required';
}

/** Which `ips.*` string a released port's `restart` word calls for, or ''. */
export function releaseNoticeKey(res) {
  const restart = res?.restart;
  if (!restart || restart === 'not_needed') return '';
  if (restart === 'scheduled' || restart === 'pending') return 'ips.portRestartScheduled';
  return 'ips.portAppliesOnStart';
}

export function isLimitError(message) {
  return /allocation limit|reached/i.test(String(message || ''));
}

export function canAllocation(server, cap, entitlementFeature) {
  if (server?.capabilities?.[cap] === false) return false;
  if (entitlementFeature) {
    const ent = (server?.entitlements || []).find((e) => e.feature === entitlementFeature);
    if (ent && ent.allowed === false) return false;
  }
  return true;
}

export function canCreateAllocation(server) {
  return canAllocation(server, 'allocation_create', 'extra_allocations');
}

/**
 * Whether the brand routes this server's extra ports through a support
 * ticket: the `extra_allocations` entitlement is withheld with the reason
 * `request_required`. The Ports card then offers "Request a port" where the
 * add button would be.
 */
export function allocationRequestRequired(server) {
  const ent = (server?.entitlements || []).find((e) => e.feature === 'extra_allocations');
  return Boolean(ent && ent.allowed === false && ent.reason === 'request_required');
}

export function canUpdateAllocation(server) {
  return canAllocation(server, 'allocation_update');
}

export function canDeleteAllocation(server) {
  return canAllocation(server, 'allocation_delete');
}

export function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
