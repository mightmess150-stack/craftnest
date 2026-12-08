/**
 * Live resource stats from the org portal's Wings snapshot.
 *
 * `GET portal/servers/{uuid}/resources` is nested: `state` at the top and
 * the numbers under `utilization`. Reading `resources.cpu_absolute` at the
 * top level is why the panel used to show zeros and never leave "unknown".
 */

export function resourceState(resources) {
  if (!resources || typeof resources !== 'object') return '';
  if (resources.is_suspended) return 'suspended';
  const raw = resources.state || resources.current_state || resources.status || '';
  return raw ? String(raw) : '';
}

/**
 * Plan limits live on the container row. A nested `limits` object is accepted
 * so a future payload shape does not zero the bars again.
 */
export function limitsFromServer(server) {
  const src =
    server?.limits && typeof server.limits === 'object' ? server.limits : server || {};
  const num = (v, fallback = 0) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  return {
    cpuPercent: num(src.cpu_percent ?? src.cpu, 100),
    memoryMb: num(src.memory_mb ?? src.memory, 0),
    diskMb: num(src.disk_mb ?? src.disk, 0),
  };
}

/**
 * Build a sample from the REST snapshot.
 *
 * @returns {null | {
 *   state: string|null,
 *   cpuAbsolute: number|null,
 *   memoryBytes: number|null,
 *   memoryLimitBytes: number|null,
 *   diskBytes: number|null,
 *   uptimeMs: number|null,
 * }}
 */
/**
 * Fold a Wings `stats` frame into the REST resources shape.
 *
 * The socket sends utilization at the top level about once a second. The
 * dashboard strip reads `resources.utilization`, so without this the panel
 * would keep polling `/resources` every five seconds and the numbers would
 * stair-step the way they used to on Minehost.
 */
export function applyStats(prev, raw) {
  let obj = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return prev;
    }
  }
  if (!obj || typeof obj !== 'object') return prev;
  const util = obj.utilization && typeof obj.utilization === 'object' ? obj.utilization : obj;
  const prevUtil = prev?.utilization && typeof prev.utilization === 'object' ? prev.utilization : {};
  const pick = (key) => (util[key] != null ? util[key] : prevUtil[key]);
  return {
    ...(prev && typeof prev === 'object' ? prev : {}),
    state: obj.state || obj.current_state || prev?.state,
    utilization: {
      ...prevUtil,
      cpu_absolute: pick('cpu_absolute'),
      memory_bytes: pick('memory_bytes'),
      memory_limit_bytes: pick('memory_limit_bytes'),
      disk_bytes: pick('disk_bytes'),
      uptime: pick('uptime'),
      network: util.network != null ? util.network : prevUtil.network,
    },
  };
}

export function sampleFromResources(resources) {
  const util = resources?.utilization;
  if (!util || typeof util !== 'object') return null;
  const num = (v) => (v == null || Number.isNaN(Number(v)) ? null : Number(v));
  return {
    state: resourceState(resources) || null,
    cpuAbsolute: num(util.cpu_absolute),
    memoryBytes: num(util.memory_bytes),
    memoryLimitBytes: num(util.memory_limit_bytes),
    diskBytes: num(util.disk_bytes),
    uptimeMs: num(util.uptime),
  };
}

export function serverDisplayName(server, fallback = 'Server') {
  const name = String(server?.name || server?.hostname || '').trim();
  return name || fallback;
}
