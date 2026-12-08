/**
 * Discord's message text, rendered as the community chat shows it.
 *
 * A mirrored message is Discord's own text: Markdown, mentions written as
 * `<@1229469217133297715>`, custom emoji as `<:catghost:1282818548854427721>`,
 * timestamps as `<t:1759920000:R>`. Printed raw, the chat showed readers those
 * tokens. This turns them back into what Discord shows, using the names the
 * mirror stored beside the message (`mentions`).
 *
 * Everything is built with `h()`, never as HTML, so a message cannot inject
 * markup whatever it contains. A link is a link only when it is `http` or
 * `https`, and opens in a new tab with `nofollow ugc`. A custom emoji is an
 * image only from Discord's CDN, by its numeric ID.
 *
 * The same file is in both storefronts; `prefix` is the brand's class prefix
 * (`mcsh-cchat-md`, `mh-cchat-md`) and `labels` the words for an unknown
 * mention, so the module itself carries no copy.
 */
import { h } from '../vendor/preact.mjs';

const MAX_INPUT = 4000;
const MAX_DEPTH = 5;
const MAX_URL = 2000;

const TOKEN = new RegExp([
  String.raw`(?<escape>\\[\\*_~|\x60>#\-\[\]()<@:.!])`,
  String.raw`(?<code>\x60\x60(?<code2>[^]+?)\x60\x60|\x60(?<code1>[^\x60\n]+)\x60)`,
  String.raw`(?<user><@!?(?<userId>\d{15,22})>)`,
  String.raw`(?<role><@&(?<roleId>\d{15,22})>)`,
  String.raw`(?<channel><#(?<channelId>\d{15,22})>)`,
  String.raw`(?<emoji><(?<animated>a?):(?<emojiName>\w{2,32}):(?<emojiId>\d{15,22})>)`,
  String.raw`(?<time><t:(?<unix>-?\d{1,13})(?::(?<style>[tTdDfFR]))?>)`,
  String.raw`(?<masked>\[(?<maskText>[^\]\n]{1,200})\]\(<?(?<maskUrl>https?:\/\/[^\s)>]{1,2000})>?\))`,
  String.raw`(?<site>\[(?<siteText>[^\]\n]{1,200})\]\((?<sitePath>\/(?![\/\\])[^\s)]{0,500})\))`,
  String.raw`(?<angle><(?<angleUrl>https?:\/\/[^\s>]{1,2000})>)`,
  String.raw`(?<url>https?:\/\/[^\s<>]{1,2000})`,
  String.raw`(?<spoiler>\|\|(?<spoilerText>[^]+?)\|\|)`,
  String.raw`(?<bold>\*\*(?<boldText>[^]+?)\*\*)`,
  String.raw`(?<underline>__(?<underlineText>[^]+?)__)`,
  String.raw`(?<italic>\*(?<italicStar>[^*\s](?:[^*]*?[^*\s])?)\*|\b_(?<italicUnder>[^_\s](?:[^_]*?[^_\s])?)_\b)`,
  String.raw`(?<strike>~~(?<strikeText>[^]+?)~~)`,
  String.raw`(?<everyone>@(?:everyone|here)\b)`,
].join('|'), 'g');

const FENCE = /\x60\x60\x60(?:([\w+#.-]{1,20})\n)?([^]*?)\x60\x60\x60/g;
const TRAILING = /[.,:;!?'"]+$/;
const EMOJI_ONLY = /^(?:\s*(?:<a?:\w{2,32}:\d{15,22}>|\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*))+\s*$/u;

const DEFAULT_LABELS = { user: 'user', role: 'role', channel: 'channel', spoiler: 'Spoiler' };

/** A path on this site a `[text](/path)` link may point at: one leading slash, no scheme, no `//` host. */
const SITE_PATH = /^\/(?![\/\\])[A-Za-z0-9\-._~\/%?=&#+]*$/;

function context(opts) {
  return {
    p: opts.prefix || 'cchat-md',
    siteLink: typeof opts.siteLink === 'function' ? opts.siteLink : null,
    mentions: opts.mentions || {},
    labels: { ...DEFAULT_LABELS, ...(opts.labels || {}) },
    locale: opts.locale,
    emojiSize: opts.emojiSize || 22,
  };
}

/** An address a link may point at: `http` or `https`, and one a URL parser accepts. */
export function safeUrl(raw) {
  const text = String(raw || '').trim();
  if (!/^https?:\/\//i.test(text) || text.length > MAX_URL) return '';
  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

/** Trailing punctuation belongs to the sentence, and a closing bracket only when it opened inside the link. */
function splitUrl(raw) {
  let url = raw;
  let tail = '';
  const punct = url.match(TRAILING);
  if (punct) {
    tail = punct[0] + tail;
    url = url.slice(0, -punct[0].length);
  }
  while (url.endsWith(')') && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) {
    tail = `)${tail}`;
    url = url.slice(0, -1);
  }
  return [url, tail];
}

function link(ctx, url, text) {
  const href = safeUrl(url);
  if (!href) return text;
  return h('a', {
    class: `${ctx.p}-link`,
    href,
    target: '_blank',
    rel: 'nofollow ugc noopener noreferrer',
    title: href,
  }, text);
}

function nameFor(map, id) {
  const value = map && Object.prototype.hasOwnProperty.call(map, id) ? map[id] : '';
  return typeof value === 'string' ? value.trim() : '';
}

function mention(ctx, kind, id) {
  const pool = ctx.mentions[kind === 'user' ? 'users' : kind === 'role' ? 'roles' : 'channels'];
  const name = nameFor(pool, id) || ctx.labels[kind];
  const sigil = kind === 'channel' ? '#' : '@';
  return h('span', { class: `${ctx.p}-mention is-${kind}` }, `${sigil}${name}`);
}

// The sizes Discord's image host resizes to; any other size answers an error.
const CDN_SIZES = [16, 20, 22, 24, 28, 32, 40, 44, 48, 64, 80, 96, 128];
const cdnSize = (px) => CDN_SIZES.find((s) => s >= px) || CDN_SIZES[CDN_SIZES.length - 1];

/**
 * Attributes for a picture on Discord's image host. The host sets a tracking
 * cookie on every answer; fetched without credentials (it allows any origin)
 * the browser neither sends nor keeps it. `crossorigin` comes before `src` so
 * the first request is already the anonymous one.
 */
export function discordImageAttrs(url) {
  return /^https:\/\/(cdn\.discordapp\.com|media\.discordapp\.net)\//.test(String(url || ''))
    ? { crossorigin: 'anonymous', referrerpolicy: 'no-referrer' }
    : {};
}

function emoji(ctx, name, id, animated) {
  const size = ctx.emojiSize;
  const url = (px) => `https://cdn.discordapp.com/emojis/${id}.${animated ? 'gif' : 'webp'}?size=${px}`;
  const widths = [...new Set([1, 1.5, 2, 3].map((k) => cdnSize(Math.ceil(size * k))))];
  return h('img', {
    ...discordImageAttrs(url(widths[0])),
    class: `${ctx.p}-emoji`,
    sizes: `${size}px`,
    srcset: widths.map((w) => `${url(w)} ${w}w`).join(', '),
    src: url(widths[0]),
    alt: `:${name}:`,
    title: `:${name}:`,
    width: size,
    height: size,
    loading: 'lazy',
    decoding: 'async',
    draggable: 'false',
  });
}

function formatTime(unix, style, locale) {
  const ms = Number(unix) * 1000;
  if (!Number.isFinite(ms)) return '';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '';
  try {
    if (style === 'R') {
      const seconds = Math.round((ms - Date.now()) / 1000);
      const steps = [[60, 'second'], [3600, 'minute'], [86400, 'hour'], [2592000, 'day'], [31536000, 'month'], [Infinity, 'year']];
      const divisors = { second: 1, minute: 60, hour: 3600, day: 86400, month: 2592000, year: 31536000 };
      const [, unit] = steps.find(([limit]) => Math.abs(seconds) < limit);
      return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(Math.round(seconds / divisors[unit]), unit);
    }
    const options = {
      t: { hour: '2-digit', minute: '2-digit' },
      T: { hour: '2-digit', minute: '2-digit', second: '2-digit' },
      d: { year: 'numeric', month: '2-digit', day: '2-digit' },
      D: { year: 'numeric', month: 'long', day: 'numeric' },
      F: { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' },
    }[style] || { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' };
    return new Intl.DateTimeFormat(locale, options).format(date);
  } catch {
    return date.toISOString();
  }
}

function reveal(e) {
  const el = e.currentTarget;
  if (!el || el.classList.contains('is-revealed')) return;
  el.classList.add('is-revealed');
  el.setAttribute('aria-expanded', 'true');
}

function spoiler(ctx, children) {
  return h('span', {
    class: `${ctx.p}-spoiler`,
    role: 'button',
    tabindex: 0,
    'aria-expanded': 'false',
    title: ctx.labels.spoiler,
    onClick: reveal,
    onKeyDown: (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        reveal(e);
      }
    },
  }, children);
}

function inline(text, ctx, depth = 0) {
  const out = [];
  if (!text) return out;
  if (depth > MAX_DEPTH) {
    out.push(text);
    return out;
  }
  const re = new RegExp(TOKEN.source, 'g');
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    last = re.lastIndex;
    const g = m.groups;
    if (g.escape) out.push(g.escape.slice(1));
    else if (g.code) out.push(h('code', { class: `${ctx.p}-code` }, g.code2 != null ? g.code2.trim() : g.code1));
    else if (g.user) out.push(mention(ctx, 'user', g.userId));
    else if (g.role) out.push(mention(ctx, 'role', g.roleId));
    else if (g.channel) out.push(mention(ctx, 'channel', g.channelId));
    else if (g.emoji) out.push(emoji(ctx, g.emojiName, g.emojiId, g.animated === 'a'));
    else if (g.time) {
      const label = formatTime(g.unix, g.style || 'f', ctx.locale);
      out.push(label ? h('time', { class: `${ctx.p}-time`, dateTime: new Date(Number(g.unix) * 1000).toISOString() }, label) : g.time);
    } else if (g.masked) out.push(link(ctx, g.maskUrl, inline(g.maskText, ctx, depth + 1)));
    else if (g.site) {
      // `[text](/path)` is a link only for a caller that renders site links (`opts.siteLink`); everyone else reads
      // it as the text it is, as before this token existed.
      const children = inline(g.siteText, ctx, depth + 1);
      if (ctx.siteLink && SITE_PATH.test(g.sitePath)) out.push(ctx.siteLink(g.sitePath, children));
      else out.push('[', ...children, `](${g.sitePath})`);
    }
    else if (g.angle) out.push(link(ctx, g.angleUrl, g.angleUrl));
    else if (g.url) {
      const [url, tail] = splitUrl(g.url);
      out.push(link(ctx, url, url));
      if (tail) out.push(tail);
    } else if (g.spoiler) out.push(spoiler(ctx, inline(g.spoilerText, ctx, depth + 1)));
    else if (g.bold) out.push(h('strong', null, inline(g.boldText, ctx, depth + 1)));
    else if (g.underline) out.push(h('u', null, inline(g.underlineText, ctx, depth + 1)));
    else if (g.italic) out.push(h('em', null, inline(g.italicStar ?? g.italicUnder, ctx, depth + 1)));
    else if (g.strike) out.push(h('s', null, inline(g.strikeText, ctx, depth + 1)));
    else if (g.everyone) out.push(h('span', { class: `${ctx.p}-mention is-everyone` }, g.everyone));
    else out.push(m[0]);
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Plain lines, quotes, subtext, headings and list items, with inline Markdown inside. */
function lines(text, ctx, depth = 0) {
  const out = [];
  const rows = text.split('\n');
  let run = [];
  const flush = () => {
    if (!run.length) return;
    const parts = [];
    run.forEach((row, i) => {
      if (i) parts.push(h('br', null));
      parts.push(...inline(row, ctx));
    });
    out.push(h('span', { class: `${ctx.p}-line` }, parts));
    run = [];
  };
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (depth === 0 && row.startsWith('>>> ')) {
      flush();
      const rest = [row.slice(4), ...rows.slice(i + 1)].join('\n');
      out.push(h('blockquote', { class: `${ctx.p}-quote` }, lines(rest, ctx, depth + 1)));
      return out;
    }
    if (depth === 0 && /^> ?/.test(row) && row.trim() !== '>') {
      flush();
      const quoted = [];
      while (i < rows.length && /^> ?/.test(rows[i])) {
        quoted.push(rows[i].replace(/^> ?/, ''));
        i += 1;
      }
      i -= 1;
      out.push(h('blockquote', { class: `${ctx.p}-quote` }, lines(quoted.join('\n'), ctx, depth + 1)));
      continue;
    }
    const sub = row.match(/^-# (.+)$/);
    if (sub) {
      flush();
      out.push(h('span', { class: `${ctx.p}-sub` }, inline(sub[1], ctx)));
      continue;
    }
    const heading = row.match(/^(#{1,3}) (.+)$/);
    if (heading) {
      flush();
      out.push(h('span', { class: `${ctx.p}-h${heading[1].length}` }, inline(heading[2], ctx)));
      continue;
    }
    const item = row.match(/^\s*[-*] (.+)$/);
    if (item) {
      flush();
      out.push(h('span', { class: `${ctx.p}-li` }, inline(item[1], ctx)));
      continue;
    }
    run.push(row);
  }
  flush();
  return out;
}

/** Whether the message is nothing but emoji, which Discord shows large. */
export function isEmojiOnly(body) {
  const text = String(body || '').trim();
  if (!text || text.length > 400) return false;
  return EMOJI_ONLY.test(text);
}

/**
 * The message as elements. Put the result in a block element (a `div`), since
 * quotes and code blocks are blocks of their own.
 *
 * `opts`: `prefix` (the class prefix), `mentions` (`{users, roles, channels}`
 * from the payload), `labels` (`{user, role, channel, spoiler}`), `locale`
 * (for timestamps), `emojiSize` (pixels; `jumboEmojiSize` when the message is
 * only emoji), `siteLink` (`(path, children) => element`: renders `[text](/path)`
 * as a link to a page on this site; without it that stays text).
 */
export function renderChatMarkup(body, opts = {}) {
  const text = String(body ?? '').slice(0, MAX_INPUT);
  const jumbo = isEmojiOnly(text);
  const ctx = context({ ...opts, emojiSize: jumbo ? (opts.jumboEmojiSize || 44) : opts.emojiSize });
  const out = [];
  let last = 0;
  const re = new RegExp(FENCE.source, 'g');
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(...lines(text.slice(last, m.index).replace(/\n$/, ''), ctx));
    out.push(h('pre', { class: `${ctx.p}-pre` }, h('code', null, m[2].replace(/^\n/, '').replace(/\n$/, ''))));
    last = re.lastIndex;
  }
  if (last < text.length) out.push(...lines(text.slice(last).replace(/^\n/, ''), ctx));
  return out;
}

/**
 * The message as one line of plain text: names for mentions, `:name:` for
 * custom emoji, the date for a timestamp, no Markdown. For a list cell, a
 * reply preview or an accessible label.
 */
export function plainChatText(body, mentions = {}, labels = {}) {
  const words = { ...DEFAULT_LABELS, ...labels };
  const users = mentions?.users || {};
  const roles = mentions?.roles || {};
  const channels = mentions?.channels || {};
  // An escaped character is set aside as a private-use code point, so the
  // Markdown passes below cannot pair it, then put back as itself.
  return String(body ?? '')
    .slice(0, MAX_INPUT)
    .replace(/\\([\\*_~|\x60>#\-\[\]()<@:.!])/g, (_, ch) => String.fromCharCode(0xE000 + ch.charCodeAt(0)))
    .replace(/\x60\x60\x60(?:[\w+#.-]{1,20}\n)?([^]*?)\x60\x60\x60/g, '$1')
    .replace(/<@!?(\d{15,22})>/g, (_, id) => `@${nameFor(users, id) || words.user}`)
    .replace(/<@&(\d{15,22})>/g, (_, id) => `@${nameFor(roles, id) || words.role}`)
    .replace(/<#(\d{15,22})>/g, (_, id) => `#${nameFor(channels, id) || words.channel}`)
    .replace(/<a?:(\w{2,32}):\d{15,22}>/g, ':$1:')
    .replace(/<t:(-?\d{1,13})(?::([tTdDfFR]))?>/g, (_, unix, style) => formatTime(unix, style || 'f') || _)
    .replace(/\[([^\]\n]{1,200})\]\(<?https?:\/\/[^\s)>]+>?\)/g, '$1')
    .replace(/<(https?:\/\/[^\s>]+)>/g, '$1')
    .replace(/\|\|([^]+?)\|\|/g, '$1')
    .replace(/\*\*([^]+?)\*\*/g, '$1')
    .replace(/__([^]+?)__/g, '$1')
    .replace(/~~([^]+?)~~/g, '$1')
    .replace(/(^|[^\w*])\*([^*\s](?:[^*]*?[^*\s])?)\*(?=[^\w*]|$)/g, '$1$2')
    .replace(/(^|\W)_([^_\s](?:[^_]*?[^_\s])?)_(?=\W|$)/g, '$1$2')
    .replace(/\x60([^\x60\n]+)\x60/g, '$1')
    .replace(/^(?:>>> |> ?|-# |#{1,3} |\s*[-*] )/gm, '')
    .replace(/[\uE000-\uE07F]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xE000))
    .replace(/\s+/g, ' ')
    .trim();
}
