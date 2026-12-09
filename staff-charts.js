/**
 * The workspace's charts: `BarList` (ranked bars), `Heatmap` (weekday by
 * hour), `TrendChart` (a line, an area or bars over time) and `Donut` (the
 * share of a whole). All of them are inline SVG or plain grids over the
 * stylesheet's tokens, with no library.
 *
 * Every one of them answers hostile numbers the same way as the formatters:
 * a value that is missing, `NaN` or infinite is drawn as nothing and written
 * as `—`, an empty set says so in a box as tall as the chart, and one point
 * is a dot. `Bars` and `Sparkline`, the older charts, stay in `staff-ui.js`.
 *
 * Pages import from `components/staff-ui.js`, which re-exports this module.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { compact, num as numText } from '../lib/staff-format.js';
import { Link, cx, go } from './staff-controls.js';

const html = htm.bind(h);

/** A number, or null for what is not one. */
function finite(value) {
  if (value == null || value === '' || typeof value === 'boolean') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

const DASH = '—';

/** A figure through a page's formatter; `—` for what is not a number or what the formatter cannot read. */
function say(value, format) {
  const n = finite(value);
  if (n == null) return DASH;
  try {
    const out = format(n);
    return out == null || out === '' ? DASH : String(out);
  } catch {
    return DASH;
  }
}

const clip = (value, max = 18) => {
  const text = value == null ? '' : String(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

// --- BarList --------------------------------------------------------------------------

/**
 * Ranked horizontal bars: `items` = [{ label, value, sub, href }], the fill
 * behind each row in proportion to the largest value. `format` writes a
 * value (the grouped number by default); a row with an `href` is a link, and
 * a long label truncates with the whole of it as its tooltip.
 */
export function BarList({ items = [], format = numText, empty = 'Nothing to show for this period', class: cls = '' }) {
  const rows = (Array.isArray(items) ? items : []).filter((item) => item && typeof item === 'object');
  if (!rows.length) return html`<p class=${cx('mcsh-quiet', 'mcsh-sm', 'mcsh-staff-barlist__empty', cls)}>${empty}</p>`;
  const values = rows.map((r) => finite(r.value));
  const max = Math.max(0, ...values.filter((v) => v != null));
  return html`
    <ul class=${cx('mcsh-staff-barlist', cls)}>
      ${rows.map((r, i) => {
        const v = values[i];
        const share = v != null && max > 0 ? Math.max(0, Math.min(100, (v / max) * 100)) : 0;
        const label = r.label == null || r.label === '' ? DASH : String(r.label);
        const body = html`
          <span class="mcsh-staff-barlist__copy">
            <span class="mcsh-staff-barlist__label" title=${label}>${label}</span>
            ${r.sub != null && r.sub !== '' && html`<span class="mcsh-staff-barlist__sub" title=${String(r.sub)}>${String(r.sub)}</span>`}
          </span>
          <span class="mcsh-staff-barlist__value">${say(v, format)}</span>
        `;
        return html`
          <li key=${i} class="mcsh-staff-barlist__row" style=${`--staff-bar:${share.toFixed(2)}%`}>
            ${r.href ? html`<${Link} href=${r.href} class="mcsh-staff-barlist__line">${body}<//>` : html`<div class="mcsh-staff-barlist__line">${body}</div>`}
          </li>
        `;
      })}
    </ul>
  `;
}

// --- Heatmap ---------------------------------------------------------------------------

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const HEAT_LEVELS = 4;

/**
 * Weekday by hour: `data` is 7 rows (Monday first, `days` names them) of 24
 * numbers, drawn from nothing to the accent in four steps relative to the
 * busiest hour. A missing row or cell is an empty one. The grid is one
 * picture for a screen reader (`ariaLabel`, or the busiest hour in words);
 * each cell carries its figure as a tooltip.
 */
export function Heatmap({ data = [], days = WEEKDAYS, format = numText, ariaLabel, empty = 'No activity for this period', class: cls = '' }) {
  const grid = WEEKDAYS.map((_, d) => Array.from({ length: 24 }, (__, hr) => finite(Array.isArray(data) ? data[d]?.[hr] : null)));
  const all = grid.flat().filter((v) => v != null && v > 0);
  const max = Math.max(0, ...all);
  if (!max) return html`<p class=${cx('mcsh-quiet', 'mcsh-sm', 'mcsh-staff-barlist__empty', cls)}>${empty}</p>`;
  const dayName = (d) => clip(days?.[d] ?? WEEKDAYS[d], 5);
  let best = { d: 0, hr: 0, v: -1 };
  grid.forEach((row, d) => row.forEach((v, hr) => { if (v != null && v > best.v) best = { d, hr, v }; }));
  const summary = ariaLabel || `Activity by weekday and hour. Busiest: ${dayName(best.d)} ${String(best.hr).padStart(2, '0')}:00, ${say(best.v, format)}`;
  return html`
    <div class=${cx('mcsh-staff-heat', cls)} role="img" aria-label=${summary}>
      <div class="mcsh-staff-heat__axis" aria-hidden="true">
        <span></span>
        ${Array.from({ length: 24 }, (_, hr) => html`<span key=${hr} class=${hr % 3 === 0 ? 'is-shown' : ''}>${hr % 3 === 0 ? String(hr).padStart(2, '0') : ''}</span>`)}
      </div>
      ${grid.map((row, d) => html`
        <div key=${d} class="mcsh-staff-heat__row" aria-hidden="true">
          <span class="mcsh-staff-heat__day">${dayName(d)}</span>
          ${row.map((v, hr) => {
            const level = v != null && v > 0 ? Math.max(1, Math.ceil((v / max) * HEAT_LEVELS)) : 0;
            return html`<span key=${hr} class=${cx('mcsh-staff-heat__cell', `is-l${level}`)} title=${`${dayName(d)} ${String(hr).padStart(2, '0')}:00 · ${say(v ?? 0, format)}`}></span>`;
          })}
        </div>
      `)}
    </div>
  `;
}

// --- TrendChart ---------------------------------------------------------------------------

const TONES = ['accent', 'info', 'warn', 'danger', 'muted'];
const PAD = { left: 46, right: 14, top: 12, bottom: 26 };

/** The first of 1, 2, 2.5, 5 and 10 times a power of ten at or above `value`. */
export function niceCeil(value) {
  if (!(value > 0)) return 1;
  const pow = 10 ** Math.floor(Math.log10(value));
  const f = value / pow;
  const step = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return step * pow;
}

/** The width of an element, kept current. `fallback` stands in until it is measured. */
function useWidth(ref, fallback = 640) {
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const read = () => { const w = Math.round(el.clientWidth); if (w > 0) setWidth(w); };
    read();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(read) : null;
    ro?.observe(el);
    window.addEventListener('resize', read);
    return () => { ro?.disconnect(); window.removeEventListener('resize', read); };
  }, []);
  return width;
}

/** The link for one point: a template with `{x}`, or a function of the x and its row. */
function pointHref(href, x, row) {
  if (!href) return '';
  if (typeof href === 'function') return String(href(x, row) || '');
  return String(href).replace(/\{x\}/g, encodeURIComponent(String(x ?? '')));
}

/**
 * Values over time. `series` = [{ key, label, dashed, tone }], `data` =
 * [{ x, ...one number per series key }], `type` line · area · bar.
 *
 * A dashed series is the comparison: a dashed line, an outlined bar. A point
 * is a column of the chart with one Tab stop for the whole chart and the
 * arrows (Home and End too) moving between columns; hovering or focusing a
 * column shows a tooltip with every series at that x. `href` (a string with
 * `{x}`, or a function of `x` and the row) makes each column a link to the
 * list behind it. `xFormat` writes an x for the axis and the tooltip,
 * `format` writes a value.
 */
export function TrendChart({
  series = [], data = [], type = 'line', format = compact, xFormat = (x) => String(x ?? ''), href, height = 220, ariaLabel, empty = 'No data for this period', class: cls = '',
}) {
  const wrap = useRef(null);
  const width = useWidth(wrap);
  const [tip, setTip] = useState(-1);
  const [stop, setStop] = useState(0);
  const cols = useRef([]);

  const lines = (Array.isArray(series) ? series : []).filter((s) => s && s.key != null);
  const spec = lines.length ? lines : [{ key: 'value', label: 'Value' }];
  let solid = 0;
  const toned = spec.map((s) => ({ ...s, tone: s.tone || (s.dashed ? 'muted' : TONES[solid++ % TONES.length]) }));
  const rows = (Array.isArray(data) ? data : []).filter((r) => r && typeof r === 'object');
  const read = rows.map((r) => toned.map((s) => finite(r[s.key])));
  const known = read.flat().filter((v) => v != null);

  if (!rows.length || !known.length) {
    return html`<div ref=${wrap} class=${cx('mcsh-staff-trend', 'is-empty', cls)} style=${`--staff-trend-h:${height}px`}><p class="mcsh-quiet mcsh-sm">${empty}</p></div>`;
  }

  const hi = niceCeil(Math.max(...known, 0));
  const lo = Math.min(...known) < 0 ? -niceCeil(-Math.min(...known)) : 0;
  const w = Math.max(240, width);
  const iw = w - PAD.left - PAD.right;
  const ih = height - PAD.top - PAD.bottom;
  const n = rows.length;
  const bars = type === 'bar';
  const band = iw / n;
  const xAt = (i) => (bars ? PAD.left + band * (i + 0.5) : n === 1 ? PAD.left + iw / 2 : PAD.left + (iw * i) / (n - 1));
  const yAt = (v) => PAD.top + ih - ((v - lo) / (hi - lo)) * ih;
  const base = yAt(Math.max(lo, 0));
  const ticks = [lo, ...(lo < 0 ? [0] : [hi / 2]), hi];

  const runs = (k) => {
    const out = [];
    let cur = [];
    read.forEach((vals, i) => {
      if (vals[k] == null) { if (cur.length) out.push(cur); cur = []; } else cur.push([xAt(i), yAt(vals[k])]);
    });
    if (cur.length) out.push(cur);
    return out;
  };

  const labelAt = (i) => {
    const parts = toned.map((s, k) => `${s.label ?? s.key} ${say(read[i][k], format)}`);
    return `${clip(xFormat(rows[i].x), 40)}: ${parts.join(', ')}`;
  };
  const step = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 90))));
  // Every `step`th label and the last, but not one that would sit on top of the last.
  const showX = (i) => i === n - 1 || (i % step === 0 && n - 1 - i >= step * 0.6);

  const move = (to) => {
    const i = Math.max(0, Math.min(n - 1, to));
    cols.current[i]?.focus?.();
    setStop(i);
  };
  const onKey = (e, i) => {
    const next = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null;
    if (next == null) return;
    e.preventDefault();
    move(next);
  };

  const tipLeft = tip >= 0 ? xAt(tip) : 0;
  const flip = tipLeft > w * 0.62;
  const showLegend = toned.length > 1;
  const barW = bars ? Math.max(2, Math.min(28, (band * 0.72) / toned.length)) : 0;

  return html`
    <div ref=${wrap} class=${cx('mcsh-staff-trend', cls)} style=${`--staff-trend-h:${height}px`}>
      ${showLegend && html`
        <ul class="mcsh-staff-trend__legend">
          ${toned.map((s, k) => html`<li key=${k}><span class=${cx('mcsh-staff-trend__swatch', `is-${s.tone}`, s.dashed && 'is-dashed')} aria-hidden="true"></span>${s.label ?? s.key}</li>`)}
        </ul>
      `}
      <svg class="mcsh-staff-trend__svg" viewBox=${`0 0 ${w} ${height}`} width=${w} height=${height} role="group" aria-label=${ariaLabel || 'Trend chart'}>
        ${ticks.map((t, k) => html`
          <g key=${k}>
            <line class="mcsh-staff-trend__grid" x1=${PAD.left} x2=${w - PAD.right} y1=${yAt(t).toFixed(1)} y2=${yAt(t).toFixed(1)} />
            <text class="mcsh-staff-trend__tick" x=${PAD.left - 8} y=${(yAt(t) + 3.5).toFixed(1)} text-anchor="end">${say(t, format)}</text>
          </g>
        `)}
        ${rows.map((r, i) => (showX(i) ? html`<text key=${`x${i}`} class="mcsh-staff-trend__tick" x=${xAt(i).toFixed(1)} y=${height - 8} text-anchor=${i === 0 && n > 1 && !bars ? 'start' : i === n - 1 && n > 1 && !bars ? 'end' : 'middle'}>${clip(xFormat(r.x), 12)}</text>` : null))}
        ${!bars && toned.map((s, k) => runs(k).map((pts, j) => (pts.length > 1 ? html`
          <g key=${`${k}-${j}`}>
            ${type === 'area' && !s.dashed && html`<path class=${cx('mcsh-staff-trend__area', `is-${s.tone}`)} d=${`M${pts[0][0].toFixed(1)},${base.toFixed(1)} ${pts.map((p) => `L${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')} L${pts[pts.length - 1][0].toFixed(1)},${base.toFixed(1)} Z`} />`}
            <polyline class=${cx('mcsh-staff-trend__line', `is-${s.tone}`, s.dashed && 'is-dashed')} points=${pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')} />
          </g>
        ` : html`<circle key=${`${k}-${j}`} class=${cx('mcsh-staff-trend__dot', `is-${s.tone}`)} cx=${pts[0][0].toFixed(1)} cy=${pts[0][1].toFixed(1)} r="3.5" />`)))}
        ${bars && rows.map((r, i) => toned.map((s, k) => {
          const v = read[i][k];
          if (v == null) return null;
          const x = xAt(i) - (barW * toned.length) / 2 + barW * k;
          const top = Math.min(yAt(v), base);
          return html`<rect key=${`${i}-${k}`} class=${cx('mcsh-staff-trend__bar', `is-${s.tone}`, s.dashed && 'is-dashed')} x=${x.toFixed(1)} y=${top.toFixed(1)} width=${(barW * 0.88).toFixed(1)} height=${Math.max(v === 0 ? 0 : 1.5, Math.abs(base - yAt(v))).toFixed(1)} rx="1.5" />`;
        }))}
        ${rows.map((r, i) => {
          const url = pointHref(href, r.x, r);
          const cx0 = xAt(i);
          const left = bars ? cx0 - band / 2 : cx0 - Math.max(6, (iw / Math.max(1, n - 1)) / 2);
          const wide = bars ? band : Math.max(12, iw / Math.max(1, n - 1));
          const on = tip === i;
          const inner = html`
            <rect class="mcsh-staff-trend__hit" x=${Math.max(PAD.left - 4, left).toFixed(1)} y=${PAD.top} width=${wide.toFixed(1)} height=${ih} />
            ${on && html`<line class="mcsh-staff-trend__guide" x1=${cx0.toFixed(1)} x2=${cx0.toFixed(1)} y1=${PAD.top} y2=${PAD.top + ih} />`}
            ${on && !bars && toned.map((s, k) => (read[i][k] == null ? null : html`<circle key=${k} class=${cx('mcsh-staff-trend__dot', `is-${s.tone}`)} cx=${cx0.toFixed(1)} cy=${yAt(read[i][k]).toFixed(1)} r="4" />`))}
          `;
          const common = {
            ref: (el) => { cols.current[i] = el; },
            class: cx('mcsh-staff-trend__col', on && 'is-on'),
            tabindex: i === Math.min(stop, n - 1) ? 0 : -1,
            'aria-label': labelAt(i),
            onFocus: () => { setTip(i); setStop(i); },
            onBlur: () => setTip((t) => (t === i ? -1 : t)),
            onMouseEnter: () => setTip(i),
            onMouseLeave: () => setTip((t) => (t === i ? -1 : t)),
            onKeyDown: (e) => onKey(e, i),
          };
          return url
            ? html`<a key=${i} ...${common} href=${url} onClick=${go(url)}>${inner}</a>`
            : html`<g key=${i} ...${common} role="img">${inner}</g>`;
        })}
      </svg>
      ${tip >= 0 && html`
        <div class=${cx('mcsh-staff-trend__tip', flip && 'is-flipped')} style=${`--staff-tip-x:${tipLeft.toFixed(1)}px`} role="presentation">
          <strong>${clip(xFormat(rows[tip].x), 40)}</strong>
          ${toned.map((s, k) => html`
            <span key=${k} class="mcsh-staff-trend__tipline">
              <span class=${cx('mcsh-staff-trend__swatch', `is-${s.tone}`, s.dashed && 'is-dashed')} aria-hidden="true"></span>
              <span class="mcsh-staff-trend__tiplabel">${s.label ?? s.key}</span>
              <span class="mcsh-staff-trend__tipvalue">${say(read[tip][k], format)}</span>
            </span>
          `)}
        </div>
      `}
    </div>
  `;
}

// --- Donut -------------------------------------------------------------------------------

/** The ring in its 100 by 100 box: the radius of the stroke's middle, its width and its length. */
const RING_R = 40;
const RING_W = 14;
const RING_C = 2 * Math.PI * RING_R;
/** The arc left open between two slices, in the ring's own units (about 1.6 degrees). */
const RING_GAP = 1.1;
/** The shortest arc a slice is drawn with, so a sliver still shows. */
const RING_MIN = 0.4;

/** A share as the legend writes it: one decimal under 10% ("9.1%"), whole numbers from there ("54%"), "<0.1%" for a sliver. */
function shareText(part, total) {
  const pct = total > 0 ? (part / total) * 100 : 0;
  if (!(pct > 0)) return '0%';
  if (pct < 0.1) return '<0.1%';
  const tenth = Math.round(pct * 10) / 10;
  if (tenth < 10) return `${tenth.toFixed(1).replace(/\.0$/, '')}%`;
  return `${Math.round(pct)}%`;
}

/**
 * The share of a whole as a ring, for up to about six parts (never a trend).
 * `items` = [{ key, label, value, tone, href, sub }] are drawn from 12
 * o'clock clockwise in the order given, with a small gap between slices, and
 * listed beside the ring: a swatch, the label (a link with `href`), the value
 * through `format`, its share of the total and `sub` as a quiet second line.
 * A slice takes the item's `tone` (accent · info · warn · danger · muted),
 * else the next of those in turn. An item of 0 or less, or one that is not a
 * number, is left out of the ring and the legend; when nothing is left the
 * ring is dashed and says `empty`. `center` = { value, label } is written in
 * the hole. The ring is one picture for a screen reader that reads every
 * slice, and each slice has its figure as a tooltip. `size` is the ring's
 * width in pixels; the legend takes the rest of the row and goes under the
 * ring when the box is narrow.
 */
export function Donut({
  items = [], format = numText, center, size = 132, ariaLabel = 'Share chart', empty = 'Nothing to show for this period', class: cls = '',
}) {
  const box = Number(size) > 0 ? Number(size) : 132;
  const parts = (Array.isArray(items) ? items : [])
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({ item, v: finite(item.value) }))
    .filter((p) => p.v != null && p.v > 0);
  const total = parts.reduce((sum, p) => sum + p.v, 0);

  if (!parts.length || !(total > 0) || !Number.isFinite(total)) {
    return html`
      <div class=${cx('mcsh-staff-donut', 'is-empty', cls)} style=${`--staff-donut-size:${box}px`}>
        <div class="mcsh-staff-donut__ring" aria-hidden="true">
          <svg class="mcsh-staff-donut__svg" viewBox="0 0 100 100" width=${box} height=${box}>
            <circle class="mcsh-staff-donut__track" cx="50" cy="50" r=${RING_R} stroke-width=${RING_W} />
          </svg>
        </div>
        <p class="mcsh-quiet mcsh-sm">${empty}</p>
      </div>
    `;
  }

  const gap = parts.length > 1 ? RING_GAP : 0;
  let at = 0;
  const slices = parts.map(({ item, v }, i) => {
    const arc = (v / total) * RING_C;
    const len = Math.max(RING_MIN, arc - gap);
    const start = at + (arc - len) / 2;
    at += arc;
    const label = item.label == null || item.label === '' ? DASH : String(item.label);
    return {
      key: item.key ?? i,
      label,
      href: item.href,
      sub: item.sub == null || item.sub === '' ? '' : String(item.sub),
      tone: TONES.includes(item.tone) ? item.tone : TONES[i % TONES.length],
      text: say(v, format),
      share: shareText(v, total),
      len,
      start,
    };
  });
  const summary = `${ariaLabel}: ${slices.map((s) => `${s.label} ${s.text} (${s.share})`).join(', ')}`;
  const middle = center && typeof center === 'object' ? center : null;
  const middleValue = middle && (typeof middle.value === 'number' ? say(middle.value, format) : middle.value);
  const showMiddle = middle && ((middleValue != null && middleValue !== '') || (middle.label != null && middle.label !== ''));

  return html`
    <div class=${cx('mcsh-staff-donut', cls)} style=${`--staff-donut-size:${box}px`}>
      <div class="mcsh-staff-donut__ring">
        <svg class="mcsh-staff-donut__svg" viewBox="0 0 100 100" width=${box} height=${box} role="img" aria-label=${summary}>
          <g transform="rotate(-90 50 50)">
            <circle class="mcsh-staff-donut__track" cx="50" cy="50" r=${RING_R} stroke-width=${RING_W} />
            ${slices.map((s) => html`
              <circle
                key=${s.key}
                class=${cx('mcsh-staff-donut__seg', `is-${s.tone}`)}
                cx="50"
                cy="50"
                r=${RING_R}
                stroke-width=${RING_W}
                stroke-dasharray=${`${s.len.toFixed(2)} ${(RING_C - s.len).toFixed(2)}`}
                stroke-dashoffset=${(-s.start).toFixed(2)}
              ><title>${`${s.label} ${s.text} (${s.share})`}</title></circle>
            `)}
          </g>
        </svg>
        ${showMiddle && html`
          <div class="mcsh-staff-donut__center">
            ${middleValue != null && middleValue !== '' && html`<span class="mcsh-staff-donut__value">${middleValue}</span>`}
            ${middle.label != null && middle.label !== '' && html`<span class="mcsh-staff-donut__label">${middle.label}</span>`}
          </div>
        `}
      </div>
      <ul class="mcsh-staff-donut__legend">
        ${slices.map((s) => html`
          <li key=${s.key} class="mcsh-staff-donut__item">
            <span class=${cx('mcsh-staff-donut__swatch', `is-${s.tone}`)} aria-hidden="true"></span>
            ${s.href
              ? html`<${Link} href=${s.href} class="mcsh-staff-donut__name" title=${s.label}>${s.label}<//>`
              : html`<span class="mcsh-staff-donut__name" title=${s.label}>${s.label}</span>`}
            <span class="mcsh-staff-donut__figure">${s.text}</span>
            <span class="mcsh-staff-donut__share">${s.share}</span>
            ${s.sub && html`<span class="mcsh-staff-donut__sub" title=${s.sub}>${s.sub}</span>`}
          </li>
        `)}
      </ul>
    </div>
  `;
}

export { html };
