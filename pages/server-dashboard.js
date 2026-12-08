/**
 * The Dashboard tab, the original's first panel surface.
 *
 * Header, a four-card live strip, then Server Plan | Boosts, the offline
 * warning, then (Server Configuration above the Danger Zone) |
 * (Server Display above World Optimization). On a phone the Danger Zone comes
 * last. Server Display sits beside
 * the configuration because the message of the day and the server name live in
 * `server.properties`. A server with no `server.boosts` has no Boosts panel
 * and keeps the older order: Server Plan | Server Display, then Server
 * Configuration | World Optimization. A card whose limit includes a boost
 * says so in its sub line, and that part scrolls to the Boosts panel. Copy
 * comes from `server.dashboard`, `server.upgrade`, `server.delete` and
 * `server.versionTab`. Live hardcodes a few plan-card strings; those stay
 * hardcoded here too.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { duration, memory, money, percent } from '../lib/format.js';
import { turnstileSiteKey, useBranding } from '../lib/branding.js';
import { loadPlans, periodUsd, planIconCardUrl, planIconUrl, priceFor, pricingIdForCycle } from '../lib/catalog.js';
import { periodKey, usePriceStore } from '../lib/pricing.js';
import { formatPrimary } from '../lib/display-currency.js';
import { BillingSelect } from '../components/billing-select.js';
import { CODES, dismissCode, offeredCode, usedCode } from '../lib/upgrade-coupon.js';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import { iconScaleStyle, tierIcon, tierKey } from '../lib/plan-tiers.js';
import { bumpPowerEpoch, isFreeServer, isPowerStale, sendServerPower, sleepPolicyOf } from '../lib/server-power.js';
import { allows } from '../lib/subusers.js';
import { isBedrockDedicated, presentUdpWindow } from '../lib/bedrock-dedicated.js';
import { useSoftwareContext } from '../lib/software-context.js';
import {
  BedrockUnreachable,
  MaxPlayersWarning,
  PlayerSlots,
  UdpWindowWarning,
  RakNetChip,
  useBedrockTransport,
  useBedrockUnreachable,
} from '../components/bedrock-dedicated.js';
import { publishWake, subscribeWake } from '../lib/wake-bus.js';
import { subscribeSleep } from '../lib/sleep-store.js';
import { serverUuidOf } from '../lib/server-ref.js';
import { BlockSkeleton } from '../components/skeleton.js';
import {
  CHECKING_POLL_MS,
  IDLE_POLL_MS,
  PENDING_POLL_MS,
  SleepPanel,
  forgetStartQueue,
  startQueuePending,
} from '../components/sleep-panel.js';
import { countdownVerdict, lifecycleBlocking } from '../lib/server-state.js';
import {
  Alert,
  ErrorState,
  Field,
  Spinner,
  UsageBar,
} from '../components/ui.js';
import { Select } from '../components/select.js';
import { showToast } from '../components/toast.js';
import { SeedCard } from '../components/seed-card.js';
import { InstallCard } from '../components/install-card.js';
import { AddonInline, CpuNudge, HeldAddons } from '../components/addon-inline.js';
import { AddonSheet } from '../components/addon-sheet.js';
import { useServerAddons } from '../lib/use-server-addons.js';
import { KIND_CPU, attachedStage, heldRows, heldQuantity, keepAddonIds, offerFor, shapeCancelAddons } from '../lib/server-addons.js';
import { HeardAboutAfterFreeOrder } from '../components/heard-about.js';
import { WorldOptimizationCard } from '../components/world-optimization-card.js';
import { ServerIconField } from '../components/server-icon-field.js';
import { BoostsPanel, revealBoosts } from '../components/boosts-panel.js';
import { newIdempotencyKey } from '../lib/billing-guard.js';
import { useGlide } from '../lib/panel-glide.js';
import { consumeUpgradeIntent } from '../lib/upgrade-intent.js';
import { beginCheckout, orderPlaced, planItem, upgradePrompt } from '../lib/tag-items.js';
import { markStale, useResource, warm } from '../lib/panel-resource.js';
import { getCurrentPath, navigate } from '../router.js';
import { useT } from '../lib/i18n.js';
import {
  MOTD_MAX_LENGTH,
  PropertiesValueError,
  asBool,
  clampMotd,
  joinListCommand,
  parseProperties,
  rawValueProblem,
  serializeProperties,
} from '../lib/server-properties.js';
import { noteServiceCancelled, refreshServices, watchServices } from '../lib/services-store.js';
import { useServices } from '../lib/use-services.js';
import { limitsFromServer, resourceState, sampleFromResources, serverDisplayName } from '../lib/server-stats.js';
import { outageActive } from '../lib/server-outage.js';
import { DeleteModal, QuoteModal, ResetModal, warmReauth } from './server-dash-modals.js';

const html = htm.bind(h);
const t = useT('server');

const PROPERTIES_PATH = '/server.properties';
const RUNNING = ['running', 'online'];
const STOPPED = ['offline', 'stopped'];
// Minecraft writes server.properties in the first seconds of a boot, after
// the daemon has already called the container running. One re-read, after it
// has had time to, fills the card in without a reload.
const FIRST_BOOT_REREAD_MS = 8000;

const JAVA_KEYS = [
  'max-players',
  'gamemode',
  'difficulty',
  'pvp',
  'allow-flight',
  'online-mode',
  'white-list',
  'level-seed',
  'hardcore',
  // Pumpkin only (from software/game-settings): its own Bedrock listener.
  'bedrock-players',
];

// Bedrock's name for the whitelist. New servers install with it off, so this
// is where it is turned on without opening the file or the console.
const BEDROCK_KEYS = [
  'max-players',
  'gamemode',
  'difficulty',
  'allow-cheats',
  'online-mode',
  'allow-list',
  'level-seed',
  'default-player-permission-level',
];

const GAMEMODES = {
  java: ['survival', 'creative', 'adventure', 'spectator'],
  bedrock: ['survival', 'creative', 'adventure'],
};

const DIFFICULTIES = ['peaceful', 'easy', 'normal', 'hard'];
const PERMISSIONS = ['visitor', 'member', 'operator'];

const MOTD_COLORS = {
  0: { name: 'Black', color: '#000000', ink: '#ffffff' },
  1: { name: 'Dark Blue', color: '#0000AA', ink: '#ffffff' },
  2: { name: 'Dark Green', color: '#00AA00', ink: '#ffffff' },
  3: { name: 'Dark Aqua', color: '#00AAAA', ink: '#ffffff' },
  4: { name: 'Dark Red', color: '#AA0000', ink: '#ffffff' },
  5: { name: 'Dark Purple', color: '#AA00AA', ink: '#ffffff' },
  6: { name: 'Gold', color: '#FFAA00', ink: '#000000' },
  7: { name: 'Gray', color: '#AAAAAA', ink: '#000000' },
  8: { name: 'Dark Gray', color: '#555555', ink: '#ffffff' },
  9: { name: 'Blue', color: '#5555FF', ink: '#ffffff' },
  a: { name: 'Green', color: '#55FF55', ink: '#000000' },
  b: { name: 'Aqua', color: '#55FFFF', ink: '#000000' },
  c: { name: 'Red', color: '#FF5555', ink: '#000000' },
  d: { name: 'Light Purple', color: '#FF55FF', ink: '#000000' },
  e: { name: 'Yellow', color: '#FFFF55', ink: '#000000' },
  f: { name: 'White', color: '#FFFFFF', ink: '#000000' },
};

// `glyph`, not `icon`: the plan steps' `icon` is mob art from another set.
const MOTD_FORMATS = [
  { code: 'l', name: 'Bold', glyph: 'bold' },
  { code: 'o', name: 'Italic', glyph: 'italic' },
  { code: 'n', name: 'Underline', glyph: 'underline' },
  { code: 'm', name: 'Strikethrough', glyph: 'strikethrough' },
  { code: 'k', name: 'Obfuscated', glyph: 'sparkles' },
  { code: 'r', name: 'Reset', glyph: 'rotate-ccw' },
];

/**
 * How `server.properties` spells the section sign. The editor shows and
 * inserts this form, because it is what the hint teaches and what the file
 * holds. The draft keeps the real `§` so it compares with the parsed file.
 */
const SECTION_ESCAPE = '\\u00A7';

const FREE_STEP = {
  ramGb: 4,
  ramMb: 3584,
  storageGb: 10,
  vcpu: 2,
  isFree: true,
  pricingId: null,
  name: 'FREE',
  icon: 'bat',
  monthly: 0,
};

function stripTags(value) {
  return String(value || '').replace(/<[^>]+>/g, '');
}

function titleCase(value) {
  return String(value || '')
    .replace(/-/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function fieldLabel(key, tt) {
  if (key === 'online-mode') return tt('dashboard.crackedServer');
  if (key === 'pvp') return 'PvP';
  return titleCase(key);
}

function fieldKind(key, value) {
  if (key === 'gamemode') return 'gamemode';
  if (key === 'difficulty') return 'difficulty';
  if (key === 'default-player-permission-level') return 'permission';
  if (key === 'max-players') return 'number';
  if (key === 'online-mode' || ['true', 'false'].includes(String(value).toLowerCase())) return 'bool';
  return 'text';
}

function numOf(...values) {
  for (const value of values) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

function ramGbOf(product) {
  const meta = product?.metadata || {};
  const cfg = product?.config_schema || {};
  return numOf(meta.ram_gb, product?.ram_gb, cfg.ram_mb ? cfg.ram_mb / 1024 : 0);
}

function storageGbOf(product) {
  const meta = product?.metadata || {};
  const cfg = product?.config_schema || {};
  return numOf(meta.disk_gb, product?.storage_gb, cfg.disk_mb ? cfg.disk_mb / 1024 : 0);
}

function vcpuOf(product) {
  const meta = product?.metadata || {};
  const cfg = product?.config_schema || {};
  return numOf(meta.vcpu, product?.vcpu_count, cfg.vcpu);
}

function pricingIdOf(product, cycle = 'monthly') {
  const fromCycle = pricingIdForCycle(product, cycle);
  if (fromCycle != null) return fromCycle;
  const wanted = String(cycle || 'monthly').toLowerCase();
  if (wanted === 'monthly' || wanted === 'month') {
    if (product?.pricing_id != null) return Number(product.pricing_id);
    if (product?.org_pricing_id != null) return Number(product.org_pricing_id);
  }
  return null;
}

function monthlyOf(product) {
  if (product?.monthly_price != null) return Number(product.monthly_price);
  if (product?.monthly_price_cents != null) return Number(product.monthly_price_cents) / 100;
  const row = priceFor(product, 'monthly');
  return row?.price != null ? Number(row.price) : 0;
}

function hasPaidPrice(product) {
  return (product?.pricing || []).some((row) => Number(row?.price) > 0);
}

function isFreeProduct(product) {
  if (product?.metadata?.free_tier != null) return Boolean(product.metadata.free_tier);
  // No monthly row is not the same as free: a plan sold only quarterly or
  // yearly used to land in the free slot and push the real free plan out.
  return monthlyOf(product) === 0 && !hasPaidPrice(product);
}

/** The tier of whatever product carries the customer's current pricing row. */
function tierOfPricing(products, pricingId) {
  const wanted = Number(pricingId);
  if (!wanted) return '';
  for (const product of products || []) {
    if ((product?.pricing || []).some((row) => Number(row?.id) === wanted)) return productTier(product);
    if (Number(product?.pricing_id) === wanted || Number(product?.org_pricing_id) === wanted) {
      return productTier(product);
    }
  }
  return '';
}

/** The storefront's word for a billing cycle (`annually` is sold as `yearly`). */
function periodOfCycle(cycle) {
  const key = String(cycle || 'monthly').toLowerCase();
  return key === 'annually' ? 'yearly' : key;
}

function stepFromProduct(product, isFree, cycle) {
  const ramGb = isFree ? 4 : ramGbOf(product);
  return {
    ramGb,
    ramMb: isFree ? 3584 : Math.round(ramGb * 1024),
    storageGb: storageGbOf(product) || (isFree ? 10 : 50),
    vcpu: vcpuOf(product) || (isFree ? 2 : 4),
    isFree,
    pricingId: pricingIdOf(product, cycle),
    period: periodOfCycle(cycle),
    price: isFree ? 0 : periodUsd(product, periodOfCycle(cycle)),
    slug: product?.slug || '',
    name: product?.name || '',
    icon: product?.metadata?.icon || '',
    monthly: monthlyOf(product),
  };
}

function productTier(product) {
  return String(product?.metadata?.tier_code || product?.hardware_tier?.code || '').toLowerCase();
}

function serviceTier(service) {
  return String(service?.product?.metadata?.tier_code || service?.metadata?.tier_code || '').toLowerCase();
}

function matchService(list, uuid, server) {
  const rows = Array.isArray(list) ? list : [];
  return (
    rows.find((svc) => String(serverUuidOf(svc) || '') === String(uuid))
    || rows.find((svc) => String(svc.id) === String(server?.org_service_id || server?.service_id || ''))
    || null
  );
}

function cpuText(step, tt) {
  return `${Number(step?.vcpu || 0) * 100}% ${tt('upgrade.cpu')}`;
}

/** Paid rows folded by RAM; a free step is always first, matching the live slider. */
function stepsFromProducts(products, currentPricingId, preferTier, cycle) {
  const byRam = new Map();
  let free = null;
  // Same tier as the plan the customer is on. The service payload does not
  // always carry a tier code; without one every RAM size was folded to the
  // dearest product, so a Budget server saw Performance names, art and prices.
  const wanted = String(preferTier || tierOfPricing(products, currentPricingId) || '').toLowerCase();
  for (const product of products || []) {
    if (isFreeProduct(product)) {
      free = stepFromProduct(product, true, 'monthly');
      continue;
    }
    const tier = productTier(product);
    if (wanted && tier && tier !== wanted) continue;
    const ram = ramGbOf(product);
    if (!ram) continue;
    const next = stepFromProduct(product, false, cycle);
    const prev = byRam.get(ram);
    const preferCurrent = Number(next.pricingId) === Number(currentPricingId);
    const keepPrev = Number(prev?.pricingId) === Number(currentPricingId);
    if (!prev || preferCurrent || (!keepPrev && next.monthly >= prev.monthly)) {
      byRam.set(ram, next);
    }
  }
  const paid = [...byRam.values()].sort((a, b) => a.ramGb - b.ramGb);
  return [free || FREE_STEP, ...paid];
}

function currentStepIndex(steps, service, server) {
  if (isFreeServer(service) || isFreeServer(server)) {
    const free = steps.findIndex((step) => step.isFree);
    return free >= 0 ? free : 0;
  }
  const pricingId = Number(service?.org_pricing_id || service?.pricing_id);
  if (pricingId) {
    const match = steps.findIndex((step) => Number(step.pricingId) === pricingId);
    if (match >= 0) return match;
  }
  const ramMb = numOf(
    server?.memory_mb,
    service?.resource?.detail?.memory_mb,
    service?.memory,
  );
  let best = -1;
  let bestRam = -1;
  steps.forEach((step, index) => {
    if (step.isFree) return;
    if (step.ramMb <= ramMb && step.ramMb > bestRam) {
      bestRam = step.ramMb;
      best = index;
    }
  });
  return best >= 0 ? best : 0;
}

function tickLabel(step, name) {
  if (step.isFree) return 'Free';
  if (step.icon === 'baby-dragon') return 'Baby';
  if (step.icon === 'ender-dragon') return 'Ender';
  if (step.icon === 'herobrine') return 'Hero';
  if (!step.icon && step.ramGb === 32) return 'Baby';
  if (!step.icon && step.ramGb === 48) return 'Ender';
  if (!step.icon && step.ramGb === 64) return 'Hero';
  return name;
}

// Any `\uXXXX` the customer types or pastes (`\u00A7`, `\u00E9`) is the
// character it names. Kept here as well as in lib/server-properties.js because
// the editor's tests run these helpers on their own.
function normalizeMotd(text) {
  return String(text || '').replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/** `§x§R§R§G§G§B§B` (Java 1.16+) at `i`: the colour and the index after it, or null. */
function hexColorAt(src, i) {
  const match = /^§[xX]((?:§[0-9a-fA-F]){6})/.exec(src.slice(i, i + 14));
  if (!match) return null;
  return { color: `#${match[1].replace(/§/g, '').toUpperCase()}`, end: i + 14 };
}

/** The CSS colour for a style's `colorCode`: a palette letter or a `#RRGGBB` from a hex code. */
function motdColorOf(code) {
  if (!code) return '#FFFFFF';
  return code.startsWith('#') ? code : MOTD_COLORS[code].color;
}

function escapeMotd(text) {
  return String(text || '').replace(/§/g, SECTION_ESCAPE);
}

function freshMotdStyle() {
  return { colorCode: '', bold: false, italic: false, underline: false, strike: false, obfuscated: false };
}

// A colour resets the decorations, as the game does: `§lBold §aplain` is not
// bold. `§r` clears the lot; an unknown code changes nothing.
function applyMotdCode(style, code) {
  if (code === 'r') return freshMotdStyle();
  if (code === 'l') return { ...style, bold: true };
  if (code === 'o') return { ...style, italic: true };
  if (code === 'n') return { ...style, underline: true };
  if (code === 'm') return { ...style, strike: true };
  if (code === 'k') return { ...style, obfuscated: true };
  if (MOTD_COLORS[code]) return { ...freshMotdStyle(), colorCode: code };
  return style;
}

/** The formatting in force at the end of `text`, either spelling of `§`. */
function motdStyleAfter(text) {
  const src = normalizeMotd(text);
  let style = freshMotdStyle();
  for (let i = 0; i + 1 < src.length; i += 1) {
    if (src[i] === '§') {
      const hex = hexColorAt(src, i);
      if (hex) {
        style = { ...freshMotdStyle(), colorCode: hex.color };
        i = hex.end - 1;
        continue;
      }
      style = applyMotdCode(style, src[i + 1].toLowerCase());
      i += 1;
    }
  }
  return style;
}

/** The codes that put `style` back after a run that changed it. */
function motdRestoreCodes(style) {
  const codes = style.colorCode?.startsWith('#')
    ? ['x', ...style.colorCode.slice(1).toLowerCase()]
    : [style.colorCode || 'r'];
  if (style.bold) codes.push('l');
  if (style.italic) codes.push('o');
  if (style.underline) codes.push('n');
  if (style.strike) codes.push('m');
  if (style.obfuscated) codes.push('k');
  return codes;
}

/**
 * `shown` with `code` applied at the selection `[start, end)`.
 *
 * Selected text gets the code in front of it and, unless the text after it
 * begins with a colour or a reset, the formatting that was in force there is
 * put back. So making the selected `Server` bold gives `§lServer` rather than
 * a `§l` typed over the word, and nothing past it changes. With nothing
 * selected the code goes in at the caret for whatever is typed next.
 * `from`/`to` is where the selection lands: on the same text, so another code
 * can follow.
 */
function applyMotdCodeAt(shown, code, start, end) {
  const token = `${SECTION_ESCAPE}${code}`;
  const before = shown.slice(0, start);
  const picked = shown.slice(start, end);
  const after = shown.slice(end);
  let restore = '';
  if (picked && after && !/^(?:\\u00[aA]7|§)[0-9a-fA-FrRxX]/.test(after)) {
    const was = motdStyleAfter(before + picked);
    const now = motdStyleAfter(before + token + picked);
    if (JSON.stringify(was) !== JSON.stringify(now)) {
      restore = motdRestoreCodes(was).map((c) => `${SECTION_ESCAPE}${c}`).join('');
    }
  }
  return {
    text: `${before}${token}${picked}${restore}${after}`,
    from: start + token.length,
    to: start + token.length + picked.length,
  };
}

function renderMotdLine(line, lineIndex) {
  const tokens = [];
  let style = freshMotdStyle();
  let buf = '';
  const flush = () => {
    if (!buf) return;
    tokens.push({ text: buf, ...style });
    buf = '';
  };
  const src = normalizeMotd(line);
  for (let i = 0; i < src.length; i += 1) {
    if (src[i] === '§' && i + 1 < src.length) {
      flush();
      const hex = hexColorAt(src, i);
      if (hex) {
        style = { ...freshMotdStyle(), colorCode: hex.color };
        i = hex.end - 1;
      } else {
        style = applyMotdCode(style, src[i + 1].toLowerCase());
        i += 1;
      }
    } else {
      buf += src[i];
    }
  }
  flush();
  if (!tokens.length) {
    return html`<span class="mcsh-motd__empty">Line ${lineIndex + 1}</span>`;
  }
  return tokens.map(
    (token, i) => html`
      <span
        key=${`${lineIndex}-${i}`}
        class=${token.obfuscated ? 'mcsh-motd__magic' : undefined}
        style=${{
          color: motdColorOf(token.colorCode),
          fontWeight: token.bold ? '700' : '400',
          fontStyle: token.italic ? 'italic' : 'normal',
          textDecoration: [token.underline && 'underline', token.strike && 'line-through']
            .filter(Boolean)
            .join(' ') || 'none',
        }}
      >${token.text}</span>
    `,
  );
}

/**
 * The file and the edition it belongs to: one read, kept by what it names, so
 * a revisit draws it at once. A Pumpkin server keeps these settings in
 * `pumpkin.toml`, so its values come from `software/game-settings`, which
 * answers them in `server.properties` words (and adds `bedrock-players`).
 */
async function readProperties(uuid) {
  const [file, context] = await Promise.all([
    api.get(`portal/servers/${uuid}/files/contents?path=${encodeURIComponent(PROPERTIES_PATH)}`)
      .then((answer) => ({ answer }), (error) => ({ error })),
    api.get(`portal/servers/${uuid}/software/context`).catch(() => null),
  ]);
  if (context?.loader_family === 'pumpkin') {
    const settings = await api.get(`portal/servers/${uuid}/software/game-settings`);
    return { pumpkin: true, values: settings?.values || {}, edition: 'java' };
  }
  if (file.error) {
    if (file.error?.status === 404) return { missing: true };
    throw file.error;
  }
  const text = typeof file.answer === 'string' ? file.answer : (file.answer?.content ?? file.answer?.contents ?? '');
  const raw = String(context?.edition || '').toLowerCase();
  return { text, edition: raw === 'bedrock' || raw === 'java' ? raw : '' };
}

const propertiesKey = (uuid) => `${uuid}:properties`;

/**
 * Start the Dashboard's reads before it is opened (the panel calls this once
 * it has drawn and the visitor has moved), so its cards draw whole.
 */
export function warmDashboard(uuid) {
  if (!uuid) return Promise.resolve();
  loadPlans().then((rows) => {
    plansNow = rows || [];
  }, () => {});
  warmReauth();
  return warm(propertiesKey(uuid), () => readProperties(uuid));
}

/** The plans the catalog gave, once it has: a Dashboard opened again draws its plan card from this at once. */
let plansNow = null;

function useServerProperties(uuid) {
  // Asked again on every visit (ttl 0), so a change made in the file manager
  // shows; what was read last time is drawn meanwhile.
  const store = useResource(propertiesKey(uuid), () => readProperties(uuid), { words: formatApiError, ttl: 0 });
  const data = store.data;
  // One function for as long as the page lives: effects that wait on a retry
  // would otherwise start their wait again on every draw.
  const reload = useRef(store.reload);
  reload.current = store.reload;
  const retry = useCallback(() => reload.current(), []);
  // A Bedrock file is read as it stands: BDS does not decode `\uXXXX` or `\n`.
  const doc = useMemo(() => {
    if (!data || data.missing) return null;
    if (data.pumpkin) return { values: data.values || {} };
    const bedrockFile = data.edition === 'bedrock'
      || (data.edition !== 'java' && /^\s*server-name\s*[=:]/m.test(data.text || ''));
    return parseProperties(data.text, { escapes: !bedrockFile });
  }, [data]);
  // What the visitor changed since the file was read; the draft is the file under it.
  const [typed, setTyped] = useState({ uuid, edits: {} });
  const edits = typed.uuid === uuid ? typed.edits : NO_EDITS;
  const draft = useMemo(() => (doc ? { ...doc.values, ...edits } : edits), [doc, edits]);
  const edition = data?.edition || (doc?.values['server-name'] != null ? 'bedrock' : 'java');

  function setValue(key, value) {
    setTyped((prev) => ({ uuid, edits: { ...(prev.uuid === uuid ? prev.edits : NO_EDITS), [key]: value } }));
  }

  async function saveKeys(keys) {
    if (!doc) throw new Error('missing');
    const changes = {};
    keys.forEach((key) => {
      if (draft[key] !== undefined) changes[key] = draft[key];
    });
    if (data?.pumpkin) {
      // Checked and written to pumpkin.toml by the API, which answers the settings after it.
      const next = await api.patch(`portal/servers/${uuid}/software/game-settings`, { values: changes });
      store.setData({ ...data, values: next?.values || { ...data.values, ...changes } });
    } else {
      const text = serializeProperties(doc, changes, { unicodeEscapes: edition !== 'bedrock' });
      await api.post(`portal/servers/${uuid}/files/write`, {
        path: PROPERTIES_PATH,
        content: text,
      });
      store.setData({ ...data, text });
    }
    setTyped((prev) => {
      const kept = { ...(prev.uuid === uuid ? prev.edits : NO_EDITS) };
      keys.forEach((key) => delete kept[key]);
      return { uuid, edits: kept };
    });
  }

  return {
    doc,
    draft,
    setValue,
    loading: data == null && !store.error,
    missing: Boolean(data?.missing),
    error: data ? '' : store.error,
    edition,
    saveKeys,
    retry,
  };
}

const NO_EDITS = {};

const noop = () => {};

/** What the configuration card's boxes hold while the file is on the way, so each draws as the control it will be. */
const GHOST_VALUES = {
  gamemode: 'survival',
  difficulty: 'easy',
  pvp: 'true',
  'allow-flight': 'false',
  'online-mode': 'true',
  'white-list': 'false',
  hardcore: 'false',
};

function PropertyField({ fieldKey, value, edition, onChange, disabled = false, tt }) {
  const id = `mcsh-prop-${fieldKey}`;
  const kind = fieldKind(fieldKey, value);
  const label = fieldLabel(fieldKey, tt);
  const inverted = fieldKey === 'online-mode';
  const shown = inverted ? (asBool(value) ? 'false' : 'true') : String(value ?? '');

  if (kind === 'gamemode' || kind === 'difficulty' || kind === 'permission') {
    const options = kind === 'gamemode'
      ? GAMEMODES[edition] || GAMEMODES.java
      : kind === 'difficulty'
        ? DIFFICULTIES
        : PERMISSIONS;
    const ns = kind === 'permission' ? 'permission' : kind;
    return html`
      <${Field} label=${label} id=${id}>
        <${Select}
          id=${id}
          value=${value}
          disabled=${disabled}
          options=${options.map((opt) => {
            const optionLabel = tt(`dashboard.${ns}.${opt}`);
            const shownLabel = optionLabel.startsWith('dashboard.') ? titleCase(opt) : optionLabel;
            return { value: opt, label: shownLabel };
          })}
          onChange=${onChange}
        />
      <//>
    `;
  }

  if (kind === 'bool') {
    return html`
      <${Field} label=${label} id=${id}>
        <${Select}
          id=${id}
          value=${shown}
          disabled=${disabled}
          options=${[
            { value: 'true', label: tt('dashboard.yes') },
            { value: 'false', label: tt('dashboard.no') },
          ]}
          onChange=${(next) => {
            onChange(inverted ? (next === 'true' ? 'false' : 'true') : next);
          }}
        />
      <//>
    `;
  }

  return html`
    <${Field} label=${label} id=${id}>
      <input
        id=${id}
        class="mcsh-input"
        type=${kind === 'number' ? 'number' : 'text'}
        min=${kind === 'number' ? 1 : undefined}
        max=${kind === 'number' ? 1000 : undefined}
        maxlength=${kind === 'number' ? undefined : (fieldKey === 'motd' ? 256 : 64)}
        value=${value ?? ''}
        disabled=${disabled}
        onInput=${(e) => onChange(e.target.value)}
      />
    <//>
  `;
}

/**
 * The properties card before server.properties exists. Minecraft writes the
 * file on the first boot, so the answer is to start the server. The card
 * says so here, with the button, instead of "the node could not complete
 * this request".
 * While the server is up (or coming up) the file is seconds away, and the
 * one useful action is to ask again. `onPower` is null when the sleep panel
 * above already carries the start (and its verification step).
 */
function PropertiesNotYet({ server, status, onPower, onRetry, tt }) {
  const [busy, setBusy] = useState(false);
  const phase = String(status || '').toLowerCase();
  const up = RUNNING.includes(phase) || phase === 'starting';
  const canStart = Boolean(onPower)
    && STOPPED.includes(phase)
    && allows(server, 'control.start')
    && !server?.lock?.locked
    && !lifecycleBlocking(server?.status);

  async function start() {
    setBusy(true);
    try {
      await onPower('start');
    } finally {
      setBusy(false);
    }
  }

  return html`
    <${Alert} tone="info">
      <p><strong>${tt('dashboard.propertiesNotYetTitle')}</strong></p>
      <p class="mcsh-mt-sm">${up ? tt('dashboard.propertiesNotYetStarting') : tt('dashboard.propertiesNotYetBody')}</p>
      ${up
        && html`
          <p class="mcsh-mt-sm">
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${onRetry}>
              ${tt('errors:load.tryAgain')}
            </button>
          </p>
        `}
      ${!up
        && canStart
        && html`
          <p class="mcsh-mt-sm">
            <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${busy} onClick=${start}>
              ${busy && html`<${Spinner} size=${14} />`}
              ${!busy && html`<${Icon} name="play" size=${14} />`}
              ${tt('dashboard.startServer')}
            </button>
          </p>
        `}
    <//>
  `;
}

/**
 * The MOTD field with its colour-code tray.
 *
 * The tray used to be a popover hung under the textarea: it lay over the hint,
 * ran past the card and rendered beneath the next panel, whose blur made the
 * swatches unreadable and unclickable. It now sits in the flow, folds open
 * under the textarea and stays open, so several codes go in without reopening
 * it. The textarea shows the file's `\u00A7` spelling; a swatch inserts that
 * at the caret.
 */
function MotdEditor({ value, onChange, disabled }) {
  const [open, setOpen] = useState(false);
  const areaRef = useRef(null);
  const shown = escapeMotd(value);

  // A raw § typed straight in (Shift+3 on a German layout) is rewritten to
  // `\u00A7` in place, with the caret kept past it. Any other `\uXXXX` typed
  // in becomes the character it names. The length limit counts those
  // characters, as the game does, and cuts after decoding, so it never lands
  // inside an escape or an emoji.
  function onInput(event) {
    const el = event.target;
    const raw = el.value;
    const decoded = clampMotd(raw, MOTD_MAX_LENGTH);
    const next = escapeMotd(decoded);
    if (next !== raw) {
      const caret = el.selectionStart ?? next.length;
      const before = escapeMotd(normalizeMotd(raw.slice(0, caret)));
      el.value = next;
      const at = Math.min(before.length, next.length);
      el.setSelectionRange(at, at);
    }
    onChange(decoded);
  }

  function insert(code) {
    const el = areaRef.current;
    const start = el?.selectionStart ?? shown.length;
    const end = el?.selectionEnd ?? start;
    const next = applyMotdCodeAt(shown, code, start, end);
    onChange(clampMotd(next.text, MOTD_MAX_LENGTH));
    setTimeout(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.from, next.to);
    }, 0);
  }

  const lines = String(value || '').split('\n').slice(0, 2);

  return html`
    <div class="mcsh-motd">
      <p class="mcsh-motd__label">${t('motd.currentPreview')}</p>
      <div class="mcsh-motd__preview" aria-hidden="true">
        ${lines.map((line, i) => html`
          <div key=${i} class="mcsh-motd__line">${renderMotdLine(line, i)}</div>
        `)}
      </div>
      <div class="mcsh-motd__edit-head">
        <p class="mcsh-motd__label">${t('motd.editMotd')}</p>
        <button
          type="button"
          class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-motd__toggle"
          title=${t('motd.insertColorCode')}
          aria-expanded=${open}
          aria-controls="mcsh-motd-tools"
          disabled=${disabled}
          onClick=${() => setOpen((v) => !v)}
        >
          <${Icon} name="palette" size=${14} />
          ${t('motd.colorCodes')}
        </button>
      </div>
      <div class="mcsh-motd__edit">
        <textarea
          ref=${areaRef}
          id="mcsh-server-motd"
          class="mcsh-input mcsh-dash__motd"
          rows="3"
          maxlength=${MOTD_MAX_LENGTH * 6}
          spellcheck=${false}
          disabled=${disabled}
          value=${shown}
          onInput=${onInput}
        ></textarea>
        <div
          id="mcsh-motd-tools"
          class=${`mcsh-motd__tools${open ? ' is-open' : ''}`}
          role="group"
          aria-label=${t('motd.colorCodes')}
        >
          <div class="mcsh-motd__tools-clip">
            <div class="mcsh-motd__tray">
              <div class="mcsh-motd__swatches">
                ${Object.entries(MOTD_COLORS).map(
                  ([code, spec]) => html`
                    <button
                      key=${code}
                      type="button"
                      class="mcsh-motd__swatch"
                      title=${`${spec.name} · ${SECTION_ESCAPE}${code}`}
                      aria-label=${spec.name}
                      style=${{ '--swatch': spec.color, '--ink': spec.ink }}
                      disabled=${disabled}
                      onClick=${() => insert(code)}
                    >
                      ${code}
                    </button>
                  `,
                )}
              </div>
              <div class="mcsh-motd__formats">
                ${MOTD_FORMATS.map(
                  (item) => html`
                    <button
                      key=${item.code}
                      type="button"
                      class="mcsh-motd__format"
                      title=${`${item.name} · ${SECTION_ESCAPE}${item.code}`}
                      aria-label=${item.name}
                      disabled=${disabled}
                      onClick=${() => insert(item.code)}
                    >
                      <${Icon} name=${item.glyph} size=${14} />
                    </button>
                  `,
                )}
              </div>
              <p class="mcsh-motd__tray-hint">${t('motd.applyHint')}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

/**
 * A usage card's sub line. A limit that includes a boost names the boosted
 * part in the partner's accent, and pressing it scrolls to the Boosts panel
 * (a server whose block is gone has no panel, so the part is plain text).
 */
function LimitSub({ plain, boostedPlain, boosted, hasPanel }) {
  if (!boosted) return plain;
  return html`
    ${boostedPlain}
    ${' '}
    ${hasPanel
      ? html`<button type="button" class="mcsh-boosted mcsh-boosted--link" onClick=${revealBoosts}>${boosted}</button>`
      : html`<span class="mcsh-boosted">${boosted}</span>`}
  `;
}

function LiveStrip({ server, resources, status, uuid, bedrock, owner = true }) {
  const sample = sampleFromResources(resources);
  const limits = limitsFromServer(server);
  const memoryMb = (sample?.memoryBytes ?? 0) / 1048576;
  const diskMb = (sample?.diskBytes ?? 0) / 1048576;
  const memoryCap = limits.memoryMb || (sample?.memoryLimitBytes ?? 0) / 1048576;
  const state = String(status || resourceState(resources) || '').toLowerCase();
  // Until the daemon has answered, a server that is not known to be down does
  // not read "Offline": that line is longer than "Active time", and writing it
  // first and then taking it back moved the cards under the strip.
  const waiting = !sample && !STOPPED.includes(state);
  const offline = STOPPED.includes(state) || (!waiting && !sample?.uptimeMs);
  const hasPanel = Boolean(server?.boosts);
  const lentCpu = Number(server?.boost_cpu_percent) || 0;
  const lentMemory = Number(server?.boost_memory_mb) || 0;
  const lentDisk = Number(server?.boost_disk_mb) || 0;
  const cpuMax = `${limits.cpuPercent || 100}%`;
  // No reading is not 0%: while the server's machine is not responding nobody
  // knows its CPU, so the card says so, as memory and disk do.
  const cpuValue = outageActive(server) ? '—' : `${(sample?.cpuAbsolute ?? 0).toFixed(1)}%`;

  return html`
    <div class="mcsh-stat-strip mcsh-dash__strip">
      <${UsageBar}
        kind="cpu"
        label="CPU"
        value=${cpuValue}
        pct=${percent(sample?.cpuAbsolute ?? 0, limits.cpuPercent || 100)}
        sub=${html`<${LimitSub}
          plain=${t('usage.ofMax', { value: cpuMax })}
          boostedPlain=${t('boosts.strip.of', { value: cpuMax })}
          boosted=${lentCpu > 0 ? t('boosts.strip.boosted', { amount: `${lentCpu}%` }) : 0}
          hasPanel=${hasPanel}
        />`}
        aside=${html`<${AddonInline} uuid=${uuid} kind=${KIND_CPU} form="chip" owner=${owner} />`}
      />
      <${UsageBar}
        kind="mem"
        label=${t('usage.memory')}
        value=${memory(memoryMb)}
        pct=${percent(memoryMb, memoryCap)}
        sub=${html`<${LimitSub}
          plain=${t('usage.of', { value: memory(memoryCap) })}
          boostedPlain=${t('boosts.strip.of', { value: memory(memoryCap) })}
          boosted=${lentMemory > 0 ? t('boosts.strip.boosted', { amount: memory(lentMemory) }) : 0}
          hasPanel=${hasPanel}
        />`}
      />
      <${UsageBar}
        kind="disk"
        label=${t('usage.disk')}
        value=${memory(diskMb)}
        pct=${percent(diskMb, limits.diskMb)}
        sub=${html`<${LimitSub}
          plain=${t('usage.of', { value: memory(limits.diskMb) })}
          boostedPlain=${t('boosts.strip.of', { value: memory(limits.diskMb) })}
          boosted=${lentDisk > 0 ? t('boosts.strip.boosted', { amount: memory(lentDisk) }) : 0}
          hasPanel=${hasPanel}
        />`}
      />
      <${UsageBar}
        kind="time"
        label=${t('usage.uptime')}
        value=${waiting ? '—' : offline ? t('usage.offline') : duration((sample?.uptimeMs || 0) / 1000)}
        sub=${offline ? t('usage.notCurrentlyRunning') : t('usage.activeTime')}
      />
    </div>
  `;
}

/**
 * One plan: its picture, its name and what it gives. `ghost` draws the same box
 * with nothing to see (the picture is left out), so a place that shows one plan
 * at a time can hold the room the biggest of them needs. `loading` draws it
 * with bars where the words go, in the same box.
 */
function PlanFace({ step, name, tt, current = false, incoming = false, ghost = false, loading = false, extraCpu = 0, onChangeCpu = null }) {
  const tp = useT('products');
  if (!step) return null;
  const cls = [
    'mcsh-dash-plan__hero',
    current && 'mcsh-dash-plan__hero--now',
    incoming && 'mcsh-dash-plan__hero--in',
    ghost && 'mcsh-dash-plan__hero--ghost',
    loading && 'is-loading',
  ].filter(Boolean).join(' ');
  const bar = (base) => (loading ? `${base} mcsh-skel` : base);
  return html`
    <div class=${cls} aria-hidden=${ghost ? 'true' : undefined}>
      <div class="mcsh-dash-plan__art">
        ${ghost
          ? null
          : loading
            ? html`<div class="mcsh-dash-plan__icon mcsh-skel"></div>`
            : html`
              <img
                class="mcsh-dash-plan__icon"
                src=${planIconCardUrl(step.icon ? planIconUrl(step.icon) : tierIcon(step.ramGb, step.isFree))}
                alt=""
                width="80"
                height="80"
                style=${iconScaleStyle(step.ramGb, step.icon)}
              />
            `}
        ${current
          && !ghost
          && !loading
          && html`
            <span class="mcsh-dash-plan__check"><${Icon} name="check" size=${16} /></span>
          `}
      </div>
      <div class="mcsh-dash-plan__copy">
        <div class="mcsh-dash-plan__name-row">
          <span class=${bar('mcsh-dash-plan__name')}>${name}</span>
          <span class=${bar('mcsh-dash-plan__badge')}>${step.isFree ? 'Auto-Sleep' : '24/7'}</span>
        </div>
        <ul class="mcsh-dash-plan__specs">
          <li class=${loading ? 'mcsh-skel' : undefined}>
            <${Icon} name="memory" size=${14} />
            ${tt('upgrade.ramAmount', { amount: step.ramGb })}
          </li>
          <li class=${loading ? 'mcsh-skel' : undefined}>
            <${Icon} name="hard-drive" size=${14} />
            ${tt('upgrade.storageAmount', { amount: step.storageGb })}
          </li>
          <li class=${loading ? 'mcsh-skel' : undefined}>
            <${Icon} name="cpu" size=${14} />
            ${cpuText(step, tt)}
            ${extraCpu > 0 && html`
              <span>${tt('serverAddons.cpuExtra', { extra: extraCpu })}</span>
              ${onChangeCpu && html`<button type="button" class="mcsh-sa-link" onClick=${onChangeCpu}>${tt('serverAddons.change')}</button>`}
            `}
          </li>
        </ul>
        <p class=${bar('mcsh-dash-plan__price')}>
          ${step.isFree
            ? tp('plans.freeForever')
            : html`<strong>${formatPrimary(step.price || 0)}</strong><span>/${tp(`plans.${periodKey(step.period)}`)}</span>`}
        </p>
      </div>
    </div>
  `;
}

/** What the plan card draws while its plans are on the way: one free step, in the shape of the real ones. */
const LOADING_STEPS = [FREE_STEP];

function PlanWidget({ uuid, server, onChanged, upgradeAsk = 0, upgradeFrom = '' }) {
  const tt = useT('server');
  const tp = useT('products');
  const [products, setProducts] = useState(() => plansNow);
  const [selected, setSelected] = useState(0);
  const [touched, setTouched] = useState(false);
  const [quote, setQuote] = useState(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState('');
  // The Free step's quote is the cancel preview. It is kept apart from the plan
  // quote, so neither can stand in for the other.
  const [freeQuote, setFreeQuote] = useState(null);
  // The add-ons the customer chose to keep when the server moves to the free plan.
  const [keptAddons, setKeptAddons] = useState(() => new Set());
  // A code a campaign or email link brought, offered until it is removed or used.
  const [code, setCode] = useState(() => offeredCode());
  const [codeError, setCodeError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [applying, setApplying] = useState(false);
  const [droppingPending, setDroppingPending] = useState(false);
  const swipe = useRef({ start: 0, end: 0 });
  const planKey = useRef('');
  const panelRef = useRef(null);
  const headingRef = useRef(null);
  const rangeRef = useRef(null);
  const answeredAsk = useRef(0);
  const checkoutItems = useRef([]);
  // Read, not polled: the panel renders the plan rather than the billing
  // status, and a plan change made here says so itself.
  const { items, loading: listing } = useServices({ poll: false });
  const billing = items == null ? undefined : matchService(items, uuid, server);
  // A free server has no paid period to keep, so it shows the plans in the
  // period picked here or on the plans page. A paid server keeps its own.
  const onFree = isFreeServer(billing) || isFreeServer(server);
  const { billingPeriod } = usePriceStore();
  const ladder = products == null
    ? null
    : stepsFromProducts(
      products,
      billing?.org_pricing_id,
      serviceTier(billing),
      onFree ? billingPeriod : (billing?.billing_cycle || 'monthly'),
    );
  // The card is drawn whole from the first frame, with bars where the plans
  // will be, so what arrives changes words and not boxes.
  const loading = ladder == null || (items == null && listing);
  const steps = ladder || LOADING_STEPS;

  useEffect(() => {
    let alive = true;
    loadPlans()
      .then((rows) => {
        plansNow = rows || [];
        if (alive) setProducts(plansNow);
      })
      .catch(() => alive && setProducts([]));
    return () => {
      alive = false;
    };
  }, []);

  // The slider follows the plan until somebody drags it. It is recomputed from
  // the shared list rather than captured once, so a plan change made anywhere
  // (here, `/account/subscriptions`, support) moves it.
  const currentIndex = loading ? 0 : currentStepIndex(steps, billing, server);
  useEffect(() => {
    if (!touched) setSelected(currentIndex);
  }, [currentIndex, touched]);

  // An upgrade waiting on its invoice. Until now the only way off it was to
  // pay, to find the subscription page, or to wait for the invoice to lapse.
  const pendingPlan = billing?.pending_plan_change
    && typeof billing.pending_plan_change === 'object'
    ? billing.pending_plan_change
    : null;

  async function dropPendingPlan() {
    if (!billing?.id || droppingPending) return;
    setDroppingPending(true);
    try {
      await api.post(`portal/services/${billing.id}/cancel-plan-change`, {});
      markStale('subscription');
      showToast(t('planPanel.pendingUpgradeCancelled'), 'ok');
      // The slider is driven by the shared list, so it has to be refetched
      // before the banner and the ticks agree about what is pending.
      await refreshServices();
      setTouched(false);
      onChanged?.();
    } catch (err) {
      showToast(formatApiError(err) || tt('upgrade.failedToApply'), 'error');
    } finally {
      setDroppingPending(false);
    }
  }

  const current = currentIndex;
  const step = steps[selected] || steps[current] || steps[0];
  const currentStep = steps[current] || step;
  const owner = billing == null || billing.is_owner !== false;
  const addons = useServerAddons(uuid, { owner: server?.is_owner !== false });
  const [cpuSheet, setCpuSheet] = useState(false);
  const extraCpu = heldQuantity(addons.attached, KIND_CPU) * 100;
  const cpuOffer = offerFor(addons.offers, KIND_CPU);
  const cpuRow = heldRows(addons.attached, KIND_CPU)[0];
  // The sheet adds more while the server has room for it. A server at the most
  // it takes goes to the add-on's own page, where it is changed or cancelled.
  const changeCpu = extraCpu > 0
    ? () => (cpuOffer?.orderable && cpuOffer.max > 0 ? setCpuSheet(true) : cpuRow && navigate(`/account/subscriptions/${cpuRow.id}`))
    : null;
  const dirty = selected !== current;
  // The Free step on a paid server ends the subscription, so it takes the
  // cancel route. A plan change has to keep the billing period and the Free
  // step carries the free plan's monthly price, so `change-plan` refused every
  // server that is billed weekly, quarterly or yearly. The cancel route also
  // marks the fallback, settles the add-ons and closes the open invoices.
  const toFree = Boolean(dirty && step?.isFree && !onFree);
  const canQuote = !loading && dirty && owner && billing?.id && (toFree || step?.pricingId);
  const fallsBackToFree = freeQuote?.falls_back_to_free === true;
  const freeAddons = toFree && fallsBackToFree ? shapeCancelAddons(freeQuote) : [];
  // Every add-on ends with the paid plan unless the customer keeps it, as in
  // the cancel dialog on the subscription page.
  const endingAddons = new Set(freeAddons.filter((row) => !keptAddons.has(row.id)).map((row) => row.id));
  const name = step.name || tp(tierKey(step.ramGb, step.isFree));
  const currentName = currentStep.name || tp(tierKey(currentStep.ramGb, currentStep.isFree));
  const upgrading = selected > current;
  const last = Math.max(steps.length - 1, 1);
  const fill = `${(selected / last) * 100}%`;

  // An upgrade prompt elsewhere in the panel sends the customer here. The
  // slider moves one step above the plan they are on and takes focus, so the
  // quote is a press away; nothing is ordered until they confirm it.
  useEffect(() => {
    if (!upgradeAsk || upgradeAsk === answeredAsk.current || loading) return;
    answeredAsk.current = upgradeAsk;
    // From a free server, the first plan with at least the free plan's memory:
    // the smaller paid plans are for small always-on servers such as proxies,
    // and stay one step to the left for whoever wants one.
    const floor = steps[current]?.isFree ? Number(steps[current].ramMb) || 0 : 0;
    const roomier = steps.findIndex((item, index) => index > current && !item.isFree && item.ramMb >= floor);
    const next = roomier > current ? roomier : Math.min(current + 1, steps.length - 1);
    if (owner && next > current) {
      setTouched(true);
      setSelected(next);
    }
    upgradePrompt(upgradeFrom, next > current ? steps[next]?.name : '');
    const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    panelRef.current?.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
    const target = rangeRef.current && !rangeRef.current.disabled ? rangeRef.current : headingRef.current;
    target?.focus({ preventScroll: true });
  }, [upgradeAsk, loading]);

  function nudge(delta) {
    if (!owner) return;
    setTouched(true);
    setSelected((cur) => Math.min(steps.length - 1, Math.max(0, cur + delta)));
  }

  function onSwipeEnd() {
    // Dragging towards the start of the line goes on, in either direction of writing.
    const delta = (swipe.current.start - swipe.current.end) * (document.documentElement.dir === 'rtl' ? -1 : 1);
    if (Math.abs(delta) > 50) nudge(delta > 0 ? 1 : -1);
    swipe.current = { start: 0, end: 0 };
  }

  async function beginChange() {
    if (!owner) {
      showToast(t('planPanel.onlyOwnerCanChangeAlert'), 'error');
      return;
    }
    if (!toFree && !step?.pricingId) {
      showToast(t('planPanel.billingPeriodUnavailable'), 'error');
      return;
    }
    if (!canQuote) return;
    if (toFree) {
      setConfirming(true);
      setFreeQuote(null);
      setKeptAddons(new Set());
      await quoteFree();
      return;
    }
    // One key per attempt, minted with the quote it belongs to. Built from the
    // service and the plan alone it repeated every time someone left a plan
    // and came back, and the server replayed the first answer: the invoice
    // already paid, or a downgrade's "Plan updated".
    planKey.current = newIdempotencyKey('plan', `${billing.id}:${step.pricingId}`);
    setConfirming(true);
    setQuote(null);
    await priceQuote(code, { checkout: true });
  }

  /** Ask what ending the paid plan returns, and whether the server stays on the free plan. */
  async function quoteFree() {
    setQuoting(true);
    setQuoteError('');
    setCodeError('');
    try {
      setFreeQuote(await api.get(`portal/services/${billing.id}/cancel-preview`, { query: { immediate: true } }));
    } catch (err) {
      setQuoteError(formatApiError(err) || tt('upgrade.failedToGetQuote'));
    } finally {
      setQuoting(false);
    }
  }

  function keepAddon(id, keep) {
    setKeptAddons((now) => {
      const next = new Set(now);
      if (keep) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  /**
   * Move a paid server to the free plan by ending its subscription now. An
   * immediate cancel deletes a server that has no free plan to fall back to,
   * so nothing is posted unless the preview said this server falls back.
   */
  async function moveToFree() {
    if (freeQuote?.falls_back_to_free !== true) return;
    setApplying(true);
    try {
      const result = await api.post(`portal/services/${billing.id}/cancel`, {
        immediate: true,
        // The API cancels only if the server moves to the free plan now. If
        // that changed since the preview, it answers 409 and deletes nothing.
        must_fall_back: true,
        keep_addon_ids: keepAddonIds(freeAddons, endingAddons),
      });
      markStale('subscription');
      // The shared list is watched and read again, as after a plan change. It
      // is told what the cancel answered first, so a server that was deleted
      // after all reads so everywhere.
      const listed = noteServiceCancelled(billing.id, result);
      const credited = Number(result?.credit_issued || 0);
      const paidOut = tt('subscriptionDetail.refundCredited', { ns: 'account', amount: money(credited, 'USD'), defaultValue: '{{amount}} credited to your balance.' });
      showToast(credited > 0 ? paidOut : result?.message || tt('upgrade.changePlan'), 'ok');
      setConfirming(false);
      setTouched(false);
      await listed;
      onChanged?.();
    } catch (err) {
      showToast(formatApiError(err) || tt('upgrade.failedToApply'), 'error');
    } finally {
      setApplying(false);
    }
  }

  /** Ask for the quote with `withCode`. A code the API refuses is said under the field and the quote comes without it. */
  async function priceQuote(withCode, { checkout = false } = {}) {
    setQuoting(true);
    setQuoteError('');
    setCodeError('');
    try {
      const data = await api.get(`portal/services/${billing.id}/plan-preview`, {
        query: { org_pricing_id: step.pricingId, ...(withCode ? { coupon_code: withCode } : {}) },
      });
      setQuote(data);
      if (checkout) {
        checkoutItems.current = [];
        if (data?.change_type === 'upgrade') {
          const value = Number(data.due_today) || 0;
          checkoutItems.current = [planItem({ slug: step.slug, name: step.name || name }, { price: value })];
          beginCheckout({ items: checkoutItems.current, value, currency: data.currency, coupon: data.coupon?.code });
        }
      }
    } catch (err) {
      const refused = withCode && err?.status === 422 && err?.detail?.coupon;
      if (refused) {
        setCodeError(err.detail.errors?.[0] || formatApiError(err));
        setQuoting(false);
        await priceQuote('', { checkout });
        return;
      }
      setQuoteError(formatApiError(err) || tt('upgrade.failedToGetQuote'));
    } finally {
      setQuoting(false);
    }
  }

  function applyCode(next) {
    const clean = String(next || '').trim().toUpperCase();
    setCode(clean);
    priceQuote(clean);
  }

  function removeCode() {
    dismissCode();
    setCode('');
    priceQuote('');
  }

  async function applyChange() {
    if (!canQuote) return;
    if (toFree) {
      await moveToFree();
      return;
    }
    setApplying(true);
    try {
      const res = await api.post(`portal/services/${billing.id}/change-plan`, {
        org_pricing_id: Number(step.pricingId),
        ...(quote?.coupon?.code ? { coupon_code: quote.coupon.code } : {}),
      }, { idempotencyKey: planKey.current });
      markStale('subscription');
      if (res?.coupon) usedCode(res.coupon);
      const invoiceId = res?.invoice_id || res?.org_invoice_id;
      if (invoiceId || res?.requires_payment) {
        // The invoice page names the plan on its payment events from this.
        if (invoiceId) orderPlaced({ invoice_id: invoiceId, requires_payment: true }, { items: checkoutItems.current });
        showToast(res?.message || tt('upgrade.changePlan'), 'ok');
        watchServices();
        navigate(`/account/invoices/${invoiceId || ''}`);
        return;
      }
      showToast(res?.message || tt('upgrade.changePlan'), 'ok');
      setConfirming(false);
      setTouched(false);
      watchServices();
      await refreshServices();
      onChanged?.();
    } catch (err) {
      showToast(formatApiError(err) || tt('upgrade.failedToApply'), 'error');
    } finally {
      setApplying(false);
    }
  }

  return html`
    <section class="mcsh-panel mcsh-dash-plan" ref=${panelRef}>
      <div class="mcsh-panel__body">
        <div class="mcsh-dash-plan__intro">
          <h2 class="mcsh-panel__title" ref=${headingRef} tabIndex="-1">${t('planPanel.title')}</h2>
          <p class="mcsh-quiet mcsh-xs">${t('planPanel.subtitle')}</p>
          ${onFree && owner && !loading && html`
            <div class="mcsh-dash-plan__period"><${BillingSelect} products=${products || []} /></div>
          `}
        </div>

        ${pendingPlan && owner
          && html`
            <div class="mcsh-dash-plan__pending">
              <div class="mcsh-dash-plan__action-copy">
                <strong>${t('planPanel.upgradeWaitingForPayment')}</strong>
                <span>
                  ${t('planPanel.staysOnCurrentPlan')}
                </span>
              </div>
              <div class="mcsh-dash-plan__pending-actions">
                ${pendingPlan.invoice_id
                  && html`
                    <a
                      class="mcsh-btn mcsh-btn-accent"
                      href=${`/account/invoices/${pendingPlan.invoice_id}`}
                      onClick=${go(`/account/invoices/${pendingPlan.invoice_id}`)}
                    >${t('planPanel.payInvoice')}</a>
                  `}
                <button
                  type="button"
                  class="mcsh-btn mcsh-btn-ghost mcsh-dash-plan-drop"
                  disabled=${droppingPending}
                  onClick=${dropPendingPlan}
                >
                  ${droppingPending ? 'Cancelling…' : 'Cancel upgrade'}
                </button>
              </div>
            </div>
          `}

        <div class="mcsh-dash-plan__stage">
          ${/* Both faces are always drawn, one over the other, so the stage is as tall as the taller one in every state and picking a plan moves nothing. */ ''}
          <div class=${`mcsh-dash-plan__layer${dirty ? ' is-off' : ''}`}>
            <${PlanFace} step=${step} name=${name} tt=${tt} current=${true} loading=${loading} extraCpu=${dirty ? 0 : extraCpu} onChangeCpu=${changeCpu} />
          </div>
          <div class=${`mcsh-dash-plan__layer${dirty ? '' : ' is-off'}`}>
            <div class="mcsh-dash-plan__compare">
              <${PlanFace} step=${currentStep} name=${currentName} tt=${tt} loading=${loading} extraCpu=${extraCpu} />
              <span class="mcsh-dash-plan__swap"><${Icon} name="arrow-right" size=${24} /></span>
              <${PlanFace} key=${dirty ? 'in' : 'idle'} step=${step} name=${name} tt=${tt} incoming=${dirty} loading=${loading} />
            </div>
          </div>
        </div>

        <div
          class="mcsh-dash-plan__mobile"
          onTouchStart=${(e) => {
            swipe.current.start = e.touches[0].clientX;
          }}
          onTouchMove=${(e) => {
            swipe.current.end = e.touches[0].clientX;
          }}
          onTouchEnd=${onSwipeEnd}
        >
          <div class="mcsh-dash-plan__pager">
            <button
              type="button"
              class="mcsh-dash-plan__arrow"
              disabled=${!owner || selected <= 0}
              aria-label=${t('planPanel.previousPlan')}
              onClick=${() => nudge(-1)}
            >
              <${Icon} name="chevron-left" size=${20} />
            </button>
            <div class="mcsh-dash-plan__pager-main">
              ${/* Keyed by plan, so a new plan is a new box: its width is its own, and nothing that was on screen is resized. */ ''}
              <${PlanFace} key=${`face:${step?.pricingId || step?.name || selected}`} step=${step} name=${name} tt=${tt} current=${!dirty} loading=${loading} extraCpu=${dirty ? 0 : extraCpu} onChangeCpu=${changeCpu} />
              ${/* Every plan's face is drawn unseen in the same place, so the pager is as tall as the tallest and the arrows stay under the pointer. */ ''}
              ${!loading && steps.map((item, index) => html`
                <${PlanFace}
                  key=${item.pricingId || item.name || index}
                  ghost=${true}
                  extraCpu=${index === current ? extraCpu : 0}
                  step=${item}
                  name=${item.name || tp(tierKey(item.ramGb, item.isFree))}
                  tt=${tt}
                />
              `)}
            </div>
            <button
              type="button"
              class="mcsh-dash-plan__arrow"
              disabled=${!owner || selected >= steps.length - 1}
              aria-label=${t('planPanel.nextPlan')}
              onClick=${() => nudge(1)}
            >
              <${Icon} name="chevron-right" size=${20} />
            </button>
          </div>
          <div class="mcsh-dash-plan__dots">
            ${steps.map(
              (item, index) => html`
                <span
                  key=${item.pricingId || item.name || index}
                  class=${index === selected ? 'is-on' : ''}
                ></span>
              `,
            )}
          </div>
        </div>

        <div class="mcsh-dash-plan__slider">
          <p class="mcsh-dash-plan__hint">
            ${owner
              ? html`
                  <span class="mcsh-dash-plan__hint-wide">${tt('upgrade.dragSlider')}</span>
                  <span class="mcsh-dash-plan__hint-narrow">${t('planPanel.useTheArrows')}</span>
                `
              : html`<span class="mcsh-dash-plan__owner">${t('planPanel.onlyOwnerCanChange')}</span>`}
          </p>
          <div class="mcsh-dash-plan__rail">
            <div class="mcsh-dash-plan__track">
              <div class="mcsh-dash-plan__fill" style=${`width:${fill}`}></div>
            </div>
            <input
              type="range"
              class="mcsh-dash-plan__range"
              ref=${rangeRef}
              min="0"
              max=${steps.length - 1}
              step="1"
              value=${selected}
              disabled=${!owner || loading}
              aria-label=${t('planPanel.serverPlan')}
              aria-valuetext=${name}
              onInput=${(e) => setSelected(Number(e.target.value))}
              onChange=${(e) => setSelected(Number(e.target.value))}
            />
            <div class="mcsh-dash-plan__ticks">
              ${!loading && steps.map((item, index) => html`
                <button
                  key=${item.pricingId || item.name || index}
                  type="button"
                  class=${`mcsh-dash-plan__tick${index === selected ? ' is-on' : ''}${index === current ? ' is-now' : ''}`}
                  style=${`left:${last ? (index / last) * 100 : 0}%;width:${last ? 100 / last : 100}%`}
                  disabled=${!owner}
                  onClick=${() => setSelected(index)}
                >
                  <span class="mcsh-dash-plan__tick-name">${tickLabel(item, item.name || tp(tierKey(item.ramGb, item.isFree)))}</span>
                  <span class="mcsh-dash-plan__tick-ram">${item.isFree ? 'Free' : item.ramGb}</span>
                </button>
              `)}
            </div>
          </div>
        </div>

        ${/* The action row is always here, with the room of its longest wording, so a plan picked fills it in and moves nothing. */ ''}
        <div class=${`mcsh-dash-plan__action${dirty && !upgrading ? ' is-down' : ''}${dirty ? '' : ' is-idle'}`}>
          <div class="mcsh-dash-plan__action-copy">
            <strong class=${loading ? 'mcsh-skel' : undefined}>
              ${dirty
                ? (upgrading ? t('planPanel.upgradeTo', { name }) : t('planPanel.downgradeTo', { name }))
                : `${tt('upgrade.currentPlan')}: ${currentName}`}
            </strong>
            <span class=${loading ? 'mcsh-skel' : undefined}>
              ${[
                tt('upgrade.ramAmount', { amount: step.ramGb }),
                tt('upgrade.storageAmount', { amount: step.storageGb }),
                dirty || extraCpu <= 0 ? cpuText(step, tt) : `${cpuText(step, tt)} ${tt('serverAddons.cpuExtra', { extra: extraCpu })}`,
              ].join(' · ')}
            </span>
          </div>
          <button
            type="button"
            class=${`mcsh-btn mcsh-dash-plan-go${dirty && upgrading ? ' mcsh-btn-accent' : ' mcsh-btn-ghost'}`}
            disabled=${!canQuote}
            onClick=${beginChange}
          >
            ${dirty ? (upgrading ? t('planPanel.upgradeServer') : t('planPanel.downgradeServer')) : tt('upgrade.changePlan')}
          </button>
        </div>
      </div>

      ${confirming
        && html`
          <${QuoteModal}
            currentStep=${currentStep}
            step=${step}
            currentName=${currentName}
            name=${name}
            quote=${toFree ? freeQuote : quote}
            quoting=${quoting}
            quoteError=${quoteError}
            code=${code}
            codeError=${codeError}
            onApplyCode=${CODES && !toFree ? applyCode : undefined}
            onRemoveCode=${removeCode}
            addons=${freeAddons}
            endingAddons=${endingAddons}
            onKeepAddon=${keepAddon}
            applying=${applying}
            onClose=${() => setConfirming(false)}
            onConfirm=${applyChange}
          />
        `}
      ${cpuSheet && cpuOffer && html`
        <${AddonSheet}
          uuid=${uuid}
          offer=${cpuOffer}
          quantity=${1}
          onClose=${() => setCpuSheet(false)}
          onChanged=${() => addons.reload()}
        />
      `}
    </section>
  `;
}

function DangerZone({ uuid, server, billing, onReset, resetting }) {
  const tt = useT('server');
  const [deleting, setDeleting] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const owner = billing == null || billing.is_owner !== false;
  const heldAddons = useServerAddons(uuid, { owner }).attached.filter((row) => attachedStage(row) !== 'none').length;
  // Reset is a reinstall, which the API gates on settings.reinstall; delete
  // ends the service and is the owner's alone. A subuser holding neither
  // key has nothing here, so the section goes rather than sitting empty.
  const canReinstall = allows(server, 'settings.reinstall');
  if (!owner && !canReinstall) return null;

  async function confirmDelete() {
    if (!billing?.id) return;
    setDeleting(true);
    setDeleteError('');
    try {
      // `delete_server`: deleted, not kept on the org's free plan the way the
      // subscription page's cancel keeps a paid server.
      const result = await api.post(`portal/services/${billing.id}/cancel`, {
        immediate: true,
        delete_server: true,
      });
      // The list is told what the cancel answered before the redirect lands:
      // a server being deleted reads so there, and cannot be opened again.
      markStale('subscription');
      noteServiceCancelled(billing.id, result);
      // The redirect leaves nowhere to show the refund, so it goes on the
      // toast that outlives the page.
      const credited = Number(result?.credit_issued || 0);
      if (credited > 0) {
        showToast(tt('subscriptionDetail.refundCredited', {
          ns: 'account',
          amount: money(credited, 'USD'),
          defaultValue: '{{amount}} credited to your balance.',
        }), 'ok');
      }
      // Replaced, not pushed: Back from the list must not return to a panel
      // that is being deleted out from under it.
      navigate('/servers', { replace: true });
    } catch (err) {
      setDeleteError(formatApiError(err));
      setDeleting(false);
    }
  }

  return html`
    <section class="mcsh-panel mcsh-dash__danger">
      <div class="mcsh-panel__head">
        <div>
          <h3 class="mcsh-panel__title">
            <${Icon} name="alert-triangle" size=${16} />
            ${tt('versionTab.dangerZone')}
          </h3>
          <p class="mcsh-quiet mcsh-xs mcsh-mt-sm">${tt('versionTab.dangerZoneDescription')}</p>
        </div>
      </div>
      <div class="mcsh-panel__body mcsh-dash-danger">
        ${canReinstall && html`
          <div class="mcsh-danger-row mcsh-danger-row--reset">
            <span class="mcsh-danger-row__icon"><${Icon} name="refresh-cw" size=${16} /></span>
            <div class="mcsh-danger-row__copy">
              <h4>${tt('dashboard.resetServer')}</h4>
              <p>${tt('dashboard.resetServerDescription')}</p>
            </div>
            <button
              type="button"
              class="mcsh-btn mcsh-btn-warn mcsh-btn--sm mcsh-dash-reset-open"
              disabled=${resetting}
              onPointerEnter=${warmReauth}
              onFocus=${warmReauth}
              onClick=${onReset}
            >
              ${resetting ? tt('dashboard.resetting') : tt('dashboard.resetServer')}
            </button>
          </div>
        `}

        ${owner
          ? html`
              <div class="mcsh-danger-row mcsh-danger-row--delete">
                <span class="mcsh-danger-row__icon"><${Icon} name="trash" size=${16} /></span>
                <div class="mcsh-danger-row__copy">
                  <h4>${tt('versionTab.deleteServer')}</h4>
                  <p>${tt('versionTab.deleteServerDescription')}</p>
                </div>
                <button
                  type="button"
                  class="mcsh-btn mcsh-btn-danger mcsh-btn--sm mcsh-dash-delete-open"
                  disabled=${!billing?.id}
                  onPointerEnter=${warmReauth}
                  onFocus=${warmReauth}
                  onClick=${() => setDeleteOpen(true)}
                >
                  ${tt('versionTab.deleteServer')}
                </button>
              </div>
            `
          : html`<p class="mcsh-quiet mcsh-sm">${tt('versionTab.onlyOwnerCanDelete')}</p>`}
      </div>
      ${deleteOpen
        && html`
          <${DeleteModal}
            busy=${deleting}
            error=${deleteError}
            addonCount=${heldAddons}
            onClose=${() => setDeleteOpen(false)}
            onConfirm=${confirmDelete}
          />
        `}
    </section>
  `;
}

export function DashboardTab({ uuid, server, resources, status, onServerSaved, onPower }) {
  const tt = useT('server');
  const owner = server?.is_owner !== false;
  const branding = useBranding();
  const props = useServerProperties(uuid);
  // What a press reveals with no room of its own (a notice above the cards, the
  // colour tray, a card that gains a line) slides what it moved into place
  // instead of jumping. Named to this page, since it measures every box in it.
  useGlide({ root: '.mcsh-dash' });

  const [ping, setPing] = useState(null);
  const [sleep, setSleep] = useState(null);
  const [waking, setWaking] = useState(false);
  const [wakeError, setWakeError] = useState('');
  const [savingDisplay, setSavingDisplay] = useState(false);
  const [savedDisplay, setSavedDisplay] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [savedConfig, setSavedConfig] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetError, setResetError] = useState('');
  const [upgradeAsk, setUpgradeAsk] = useState(0);
  const [upgradeFrom, setUpgradeFrom] = useState('');
  // The sleep panel names its button; a click event, or the `?upgrade=1` link
  // every lock and notice uses, is a `link`.
  const askUpgrade = useCallback((source) => {
    setUpgradeFrom(typeof source === 'string' && source ? source : 'link');
    setUpgradeAsk((n) => n + 1);
  }, []);
  useEffect(() => {
    if (consumeUpgradeIntent()) askUpgrade('link');
  }, [askUpgrade]);
  const { items } = useServices({ poll: false });
  const billing = items == null ? null : matchService(items, uuid, server);

  const policy = String(sleep?.policy || sleepPolicyOf(server) || '').toLowerCase();
  const phase = String(sleep?.phase || '').toLowerCase();
  const liveRunning = RUNNING.includes(String(status).toLowerCase());
  const stopped = STOPPED.includes(String(status).toLowerCase());
  const stopping = ['stopping', 'stopped'].includes(String(status).toLowerCase()) && !waking;
  const startingUp = startQueuePending(sleep, { waking, liveRunning, stopping });
  const liveDown = stopped && !startingUp;
  const sleepAwake = (phase === 'awake' || liveRunning) && !liveDown && !startingUp;
  // The sleep panel is a way to start the server. While the machine it lives
  // on is away nothing starts, and the notice over the tabs says so.
  const showSleepBanner = policy === 'free' && !sleepAwake && !outageActive(server);

  useEffect(() => {
    if (!showSleepBanner) return undefined;
    let alive = true;
    api
      .get(`portal/servers/${uuid}/status-ping`)
      .then((data) => alive && setPing(data))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [uuid, showSleepBanner]);

  // Fast while a start is in flight, fast while the block still reads
  // "checking who's on" (the witness settles it within a minute), idle
  // otherwise. The poll is the panel's one shared timer (`lib/sleep-store.js`):
  // it stops while the tab is hidden and asks again the moment it is shown.
  const checking = liveRunning && countdownVerdict(sleep, { running: true }).reason === 'unconfirmed';
  useEffect(() => {
    const cadence = startingUp ? PENDING_POLL_MS : checking ? CHECKING_POLL_MS : IDLE_POLL_MS;
    return subscribeSleep(uuid, (data) => setSleep(data?.sleep || null), { intervalMs: cadence });
  }, [uuid, startingUp, checking]);

  useEffect(() => {
    if (!uuid) return undefined;
    return subscribeWake(uuid, (next) => {
      setSleep(next || null);
      setWaking(false);
    });
  }, [uuid]);

  useEffect(() => {
    if (!liveRunning) return;
    setSleep((prev) => forgetStartQueue(prev));
  }, [liveRunning]);

  // A free server that has never booted has no server.properties, whatever
  // the daemon said when asked for it: the sleep view knows, and its word
  // turns a failed read into the missing-file card rather than a node error.
  // Only knowable for a free server; a paid one relies on the API's 404.
  const neverStarted = sleep?.has_ever_started === false;
  const propertiesMissing = props.missing || (Boolean(props.error) && neverStarted);

  // The file is written seconds after the daemon calls the server running.
  // When it comes up with the card still empty, ask once more after that.
  const unreadRef = useRef(false);
  unreadRef.current = propertiesMissing || Boolean(props.error);
  useEffect(() => {
    if (!liveRunning || !unreadRef.current) return undefined;
    const timer = setTimeout(() => {
      if (unreadRef.current) props.retry();
    }, FIRST_BOOT_REREAD_MS);
    return () => clearTimeout(timer);
  }, [liveRunning, props.retry]);

  async function wake(token) {
    const epoch = bumpPowerEpoch(uuid);
    setWaking(true);
    setWakeError('');
    try {
      const result = await api.post(
        `portal/servers/${uuid}/wake`,
        token ? { turnstile_token: token } : undefined,
      );
      if (isPowerStale(uuid, epoch)) return;
      setSleep(result?.sleep || null);
      publishWake(uuid, result?.sleep || null);
    } catch (err) {
      if (!isPowerStale(uuid, epoch)) setWakeError(formatApiError(err));
    } finally {
      if (!isPowerStale(uuid, epoch)) setWaking(false);
    }
  }

  const bedrock = props.edition === 'bedrock';
  const softwareContext = useSoftwareContext(uuid).data;
  const bedrockDedicated = isBedrockDedicated(softwareContext);
  const udpWindow = presentUdpWindow(softwareContext?.bedrock_udp_window);
  const listenerDown = useBedrockUnreachable(uuid, bedrockDedicated && liveRunning && !startingUp);
  const transport = useBedrockTransport(uuid);
  const hasMotd = props.doc?.values.motd != null;
  const hasName = props.doc?.values['server-name'] != null;
  const motdChanged = hasMotd && String(props.draft.motd ?? '') !== String(props.doc.values.motd ?? '');
  const nameChanged = bedrock
    && hasName
    && String(props.draft['server-name'] ?? '') !== String(props.doc.values['server-name'] ?? '');
  const displayDirty = motdChanged || nameChanged;
  // BDS reads the name raw and stops it at a second `=`, so the editor
  // refuses what the file cannot hold instead of saving a different name.
  const nameProblem = bedrock && hasName ? rawValueProblem('server-name', props.draft['server-name']) : null;
  const nameError = nameProblem === 'equals'
    ? tt('dashboard.serverNameEquals')
    : nameProblem === 'lineBreak'
      ? tt('dashboard.serverNameLineBreak')
      : '';

  const keys = bedrock ? BEDROCK_KEYS : JAVA_KEYS;
  const present = keys.filter((key) => props.doc?.values[key] !== undefined);
  const configChanged = present.filter(
    (key) => String(props.draft[key] ?? '') !== String(props.doc?.values[key] ?? ''),
  );
  // The config panel writes server.properties through files/write, which the
  // API gates on file.update. A subuser without it reads the fields and gets
  // no Save button, rather than editing into a 403.
  const canEditConfig = allows(server, 'file.update');
  // The join list is the one property with a live switch: saving it also sends
  // `whitelist on|off` (Bedrock: `allowlist`) to the console, which the API
  // gates on control.console. Without it the file is still written and the
  // toggle waits for the restart like the other fields.
  const canCommand = allows(server, 'control.console');
  // While the file is on its way the note says what it will say, so the card
  // has its height before the fields do.
  const joinListKey = present.find((key) => key === 'white-list' || key === 'allow-list')
    || (props.loading ? 'white-list' : undefined);
  const configNote = [
    tt('dashboard.changesRequireRestart'),
    joinListKey && canCommand
      ? tt('dashboard.joinListLive', {
        label: fieldLabel(joinListKey, tt),
        defaultValue: '{{label}} is applied to a running server straight away, without a restart.',
      })
      : '',
  ].filter(Boolean).join(' ');
  const offlineMode = props.draft['online-mode'] !== undefined && !asBool(props.draft['online-mode']);

  function flash(setter) {
    setter(true);
    setTimeout(() => setter(false), 3000);
  }

  async function saveDisplay() {
    if (!displayDirty || nameProblem) return;
    setSavingDisplay(true);
    try {
      const writes = [];
      if (motdChanged) writes.push('motd');
      if (nameChanged) writes.push('server-name');
      if (writes.length) await props.saveKeys(writes);
      flash(setSavedDisplay);
    } catch (err) {
      showToast(
        err instanceof PropertiesValueError
          ? tt(err.problem === 'equals' ? 'dashboard.serverNameEquals' : 'dashboard.serverNameLineBreak')
          : formatApiError(err) || tt('dashboard.failedToSaveCustomization'),
        'error',
      );
    } finally {
      setSavingDisplay(false);
    }
  }

  // Sent before the file is written, not after: a Java server answers
  // `whitelist on` by rewriting server.properties from its own copy, which
  // would undo everything else in this save had the write already landed.
  // Writing second leaves the file the way the panel has it.
  async function applyJoinList(keys) {
    const applied = [];
    for (const key of keys) {
      const command = joinListCommand(key, props.draft[key]);
      if (!command) continue;
      try {
        await api.post(`portal/servers/${uuid}/command`, { command });
        applied.push(key);
      } catch {
        // The file write below still carries it to the next restart.
      }
    }
    return applied;
  }

  async function saveConfig() {
    if (!configChanged.length) return;
    setSavingConfig(true);
    try {
      const applied = liveRunning && canCommand ? await applyJoinList(configChanged) : [];
      await props.saveKeys(configChanged);
      flash(setSavedConfig);
      if (applied.length) {
        showToast(tt('dashboard.joinListApplied', {
          label: applied.map((key) => fieldLabel(key, tt)).join(', '),
          defaultValue: '{{label}} applied. No restart needed.',
        }), 'ok');
      }
    } catch (err) {
      showToast(formatApiError(err) || tt('dashboard.failedToSaveProperties'), 'error');
    } finally {
      setSavingConfig(false);
    }
  }

  // Runs once the reset dialog's password step-up has passed. The API asks
  // for the server's name on every reinstall of a server that installed, so
  // no client can wipe one on a bare click; the step-up is the customer's
  // confirmation and the name rides along with it.
  async function confirmBedrockReset() {
    setResetting(true);
    setResetError('');
    try {
      await api.post(`portal/servers/${uuid}/reinstall`, {
        confirm_server_name: String(server?.name || ''),
      });
      setTimeout(() => {
        sendServerPower(uuid, 'start', { free: isFreeServer(server) }).catch(() => {});
      }, 5000);
      setResetOpen(false);
      showToast(tt('dashboard.resetting'), 'ok');
      navigate(`/servers/${uuid}/installing`);
    } catch (err) {
      setResetError(formatApiError(err));
      setResetting(false);
    }
  }

  function resetServer() {
    // A `server-name` property means Bedrock. Bedrock installs latest, so
    // there is nothing to pick: the dialog is the password step-up alone.
    if (props.draft['server-name'] != null) {
      setResetError('');
      setResetOpen(true);
      return;
    }
    // Java picks what to reinstall. That is the Software tab's install panel
    // in reset mode: software strip, versions, password step-up, all inline.
    navigate(`${getCurrentPath()}?tab=server-software&reset=1`);
  }

  const displaySaveLabel = savingDisplay
    ? tt('dashboard.saving')
    : savedDisplay
      ? tt('dashboard.saved')
      : tt('dashboard.save');

  const configSaveLabel = savingConfig
    ? tt('dashboard.saving')
    : savedConfig
      ? tt('dashboard.saved')
      : tt('dashboard.saveChanges');

  const hasBoosts = Boolean(server?.boosts);

  const displayPanel = html`
    <section class="mcsh-panel mcsh-dash__display">
      <div class="mcsh-panel__head">
        <div>
          <span class="mcsh-panel__title">
            <${Icon} name="file-text" size=${16} />
            ${tt('dashboard.serverDisplay')}
          </span>
          <p class="mcsh-quiet mcsh-xs mcsh-mt-sm">${tt(bedrock ? 'dashboard.bedrockDisplaySubtitle' : 'dashboard.serverDisplaySubtitle')}</p>
        </div>
        <button
          type="button"
          class="mcsh-btn mcsh-btn-outline mcsh-btn--sm mcsh-dash__save"
          disabled=${!displayDirty || Boolean(nameProblem) || savingDisplay || props.loading}
          onClick=${saveDisplay}
        >
          ${savingDisplay && html`<${Spinner} size=${14} />`}
          ${!savingDisplay && savedDisplay && html`<${Icon} name="check" size=${14} />`}
          ${displaySaveLabel}
        </button>
      </div>
      <div class="mcsh-panel__body mcsh-stack">
        ${/* The icon saves on its own, apart from the Save button above. It shows
             nothing for software with no server list icon (Bedrock). */ ''}
        <${ServerIconField} uuid=${uuid} server=${server} />
        ${props.loading && html`
          <div class="mcsh-dash__ghost" aria-hidden="true">
            <${Field} label=${tt('dashboard.messageOfDay')} hint=${tt('dashboard.motdHint')} id="mcsh-server-motd">
              <${MotdEditor} value="" onChange=${noop} disabled=${true} />
            <//>
            <div class="mcsh-skel mcsh-dash__ghost-skel"></div>
          </div>
        `}
        ${bedrock
          && !props.loading
          && hasName
          && html`
            <${Field} label=${tt('dashboard.serverName')} id="mcsh-server-name" error=${nameError}>
              <input
                id="mcsh-server-name"
                class="mcsh-input"
                aria-invalid=${nameError ? 'true' : undefined}
                maxlength="191"
                placeholder=${tt('dashboard.serverNamePlaceholder')}
                value=${props.draft['server-name'] ?? ''}
                onInput=${(e) => props.setValue('server-name', e.target.value)}
              />
            <//>
          `}
        ${propertiesMissing
          && !props.loading
          && html`<p class="mcsh-quiet mcsh-sm">${tt('dashboard.displayNotYet')}</p>`}
        ${!propertiesMissing
          && !props.loading
          && hasMotd
          && html`
            <${Field}
              label=${tt('dashboard.messageOfDay')}
              hint=${tt('dashboard.motdHint')}
              id="mcsh-server-motd"
            >
              <${MotdEditor}
                value=${props.draft.motd ?? ''}
                onChange=${(v) => props.setValue('motd', v)}
                disabled=${props.loading}
              />
            <//>
          `}
      </div>
    </section>
  `;

  // Unused-chunk cleanup beside the configuration: what it reclaimed, the
  // switch on a paid plan, the once-a-day manual run. It renders nothing on a
  // server the API reports no world_optimization block for, and the
  // configuration panel then takes the whole row (or, with boosts, Server
  // Display is alone in its column).
  const worldCard = html`<${WorldOptimizationCard} uuid=${uuid} server=${server} status=${status} />`;

  return html`
    <div class="mcsh-dash">
      <div class="mcsh-dash__head">
        <span class="mcsh-dash__mark"><${Icon} name="activity" size=${20} /></span>
        <div>
          <h1 class="mcsh-h3">${tt('dashboard.title')}</h1>
          <p class="mcsh-muted mcsh-sm">${tt('dashboard.subtitle')}</p>
        </div>
      </div>

      <${HeardAboutAfterFreeOrder} serviceId=${server?.org_service_id ?? server?.service_id} uuid=${uuid} />

      ${/* A server ordered from a snapshot: the restore it is waiting on,
           running, done with, or failed. Renders nothing on any other
           server. */ ''}
      <${InstallCard} uuid=${uuid} server=${server} onServerChange=${onServerSaved} />
      <${SeedCard} uuid=${uuid} server=${server} />

      ${showSleepBanner
        && html`
          <${SleepPanel}
            sleep=${sleep}
            ping=${ping}
            liveRunning=${liveRunning}
            stopped=${stopped}
            waking=${waking}
            stopping=${stopping}
            wakeError=${wakeError}
            onWake=${wake}
            onUpgrade=${askUpgrade}
            turnstileSiteKey=${turnstileSiteKey(branding)}
            boosts=${server?.boosts ?? null}
            uuid=${uuid}
          />
        `}

      ${listenerDown && html`<${BedrockUnreachable} />`}

      <${LiveStrip} server=${server} resources=${resources} status=${status} uuid=${uuid} bedrock=${bedrock} owner=${owner} />
      <${CpuNudge}
        uuid=${uuid}
        owner=${owner}
        cpuAbsolute=${sampleFromResources(resources)?.cpuAbsolute}
        limitPercent=${limitsFromServer(server).cpuPercent}
      />

      <div class="mcsh-dash__pair">
        <div class="mcsh-dash__col">
          <${PlanWidget} uuid=${uuid} server=${server} onChanged=${onServerSaved} upgradeAsk=${upgradeAsk} upgradeFrom=${upgradeFrom} />
          <${HeldAddons} uuid=${uuid} owner=${owner} />
        </div>

        ${hasBoosts
          ? html`<${BoostsPanel} uuid=${uuid} server=${server} bedrock=${bedrock} />`
          : displayPanel}
      </div>

      ${offlineMode
        && html`
          <${Alert} tone="warn">
            <strong>${tt('dashboard.offlineModeWarning')}</strong>
            <p class="mcsh-mt-sm">${stripTags(tt('dashboard.offlineModeDesc'))}</p>
            <p class="mcsh-mt-sm"><strong>${tt('dashboard.secureYourServer')}</strong></p>
            <ul class="mcsh-dash__tips">
              <li>${tt('dashboard.offlineTip1')}</li>
              <li>${tt('dashboard.offlineTip2')}</li>
              <li>${tt('dashboard.offlineTip3')}</li>
              <li>${tt('dashboard.offlineTip4')}</li>
            </ul>
          <//>
        `}

      <div class="mcsh-dash__pair mcsh-dash__pair--config">
        <section class="mcsh-panel mcsh-dash__config">
          <div class="mcsh-panel__head">
            <div>
              <span class="mcsh-panel__title">
                <${Icon} name="settings" size=${16} />
                ${tt('dashboard.serverConfig')}
              </span>
              <p class="mcsh-quiet mcsh-xs mcsh-mt-sm">
                ${bedrock ? tt('dashboard.bedrockEdition') : tt('dashboard.javaEdition')}
                ${bedrock && html` <${RakNetChip} transport=${transport} />`}
                ${' · '}
                ${tt('dashboard.serverPropertiesFile')}
              </p>
            </div>
            ${canEditConfig && html`
              <button
                type="button"
                class="mcsh-btn mcsh-btn-outline mcsh-btn--sm mcsh-dash__save"
                disabled=${!configChanged.length || savingConfig}
                onClick=${saveConfig}
              >
                ${savingConfig && html`<${Spinner} size=${14} />`}
                ${!savingConfig && savedConfig && html`<${Icon} name="check" size=${14} />`}
                ${configSaveLabel}
              </button>
            `}
          </div>
          <div class="mcsh-panel__body mcsh-stack">
            ${props.loading && html`
              <div class="mcsh-dash__ghost mcsh-stack" aria-hidden="true">
                <div class="mcsh-dash__fields">
                  ${JAVA_KEYS.map((key) => html`
                    <${PropertyField}
                      key=${key}
                      fieldKey=${key}
                      edition="java"
                      value=${GHOST_VALUES[key] ?? ''}
                      onChange=${noop}
                      disabled=${true}
                      tt=${tt}
                    />
                  `)}
                </div>
                <p class="mcsh-quiet mcsh-xs">${configNote}</p>
                <div class="mcsh-skel mcsh-dash__ghost-skel"></div>
              </div>
            `}
            ${propertiesMissing
              && !props.loading
              && html`
                <${PropertiesNotYet}
                  server=${server}
                  status=${status}
                  onPower=${showSleepBanner ? null : onPower}
                  onRetry=${props.retry}
                  tt=${tt}
                />
              `}
            ${props.error && !propertiesMissing && html`<${ErrorState} message=${props.error} onRetry=${props.retry} />`}
            ${props.doc
              && !present.length
              && html`<p class="mcsh-muted mcsh-sm">${tt('dashboard.noConfigProperties')}</p>`}
            ${present.length > 0
              && html`
                <div class="mcsh-dash__fields">
                  ${present.map(
                    (key) => html`
                      <${PropertyField}
                        key=${key}
                        fieldKey=${key}
                        edition=${bedrock ? 'bedrock' : 'java'}
                        value=${props.draft[key] ?? ''}
                        onChange=${(v) => props.setValue(key, v)}
                        disabled=${!canEditConfig}
                        tt=${tt}
                      />
                    `,
                  )}
                </div>
              `}
            ${bedrockDedicated && props.doc && html`
              <${MaxPlayersWarning} value=${props.draft['max-players']} windowInfo=${udpWindow} />
              <${PlayerSlots} windowInfo=${udpWindow} />
              <${UdpWindowWarning} windowInfo=${udpWindow} />
            `}
            ${props.doc
              && html`<p class="mcsh-quiet mcsh-xs">${configNote}</p>`}
          </div>
        </section>

        <div class="mcsh-dash__col mcsh-dash__side">
          ${hasBoosts && displayPanel}
          ${worldCard}
        </div>

        ${/* Under the configuration on a wide screen, last on a phone. */ ''}
        <${DangerZone}
          uuid=${uuid}
          server=${server}
          billing=${billing}
          onReset=${resetServer}
          resetting=${resetting}
        />
      </div>

      ${resetOpen
        && html`
          <${ResetModal}
            busy=${resetting}
            error=${resetError}
            onClose=${() => setResetOpen(false)}
            onConfirm=${confirmBedrockReset}
          />
        `}
    </div>
  `;
}
