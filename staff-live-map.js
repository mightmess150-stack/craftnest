/**
 * The Live page's map: the visitors on a world map, drawn on two stacked
 * canvases (the land and borders below, the dots above).
 *
 * The libraries are loaded here and nowhere else, with `import()` once the
 * map mounts: `vendor/d3-geo.mjs` (the Natural Earth projection and the path
 * writer), `vendor/topojson-client.mjs` and `vendor/world-countries-110m.json`
 * (Natural Earth country shapes at 1:110m, from the `world-atlas` package).
 * Only `pages/staff-live.js` imports this module, and only the Live route
 * imports that page, so no other page of the storefront pays for the map.
 *
 * What the member can do: drag to pan, the buttons to zoom, pinch on a touch
 * screen, hold Ctrl or Cmd and turn the wheel (a plain wheel scrolls the page),
 * "World" and "Fit" to frame the planet or the visitors. With the map focused,
 * the arrow keys step through the dots (busiest first) and the view follows,
 * `+` and `-` zoom, `0` is World and `f` is Fit. A dot is sized against the
 * busiest dot on the map (the busiest is the biggest, a lone visitor the
 * smallest) and coloured by the furthest stage among its visitors. Dots that
 * would touch join into one, so none covers another at any zoom; they regroup
 * when the zoom changes and stay put when the map is dragged. The dots in a
 * cart or at the checkout pulse while the map is on screen, and stand still
 * under `prefers-reduced-motion`. The visitors table under the map
 * is the accessible equivalent of the picture.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { Button, cx, num } from './staff-ui.js';

const html = htm.bind(h);

export const STAGES = ['browsing', 'cart', 'checkout', 'purchased'];
export const STAGE_LABEL = { browsing: 'Browsing', cart: 'Cart', checkout: 'Checkout', purchased: 'Purchased' };
/** The token each stage is drawn with; read from the stylesheet when the map starts. */
const STAGE_TOKEN = { browsing: '--mcsh-info', cart: '--mcsh-warn', checkout: '--mcsh-accent-bright', purchased: '--mcsh-text' };
/** Which stage a dot shows when visitors in different ones share it: the one closest to paying wins. */
const STAGE_RANK = { checkout: 3, cart: 2, purchased: 1, browsing: 0 };
const PULSING = new Set(['cart', 'checkout']);

const PAD = 10;
const K_MAX = 12;
/** The grid a first pass groups visitors on, in screen pixels: no dot is wider than this. */
export const CELL_PX = 28;
/** A dot's radius runs from `R_MIN` (a lone visitor beside the busiest dot) to `R_MAX` (the busiest dot). */
export const R_MIN = 4;
export const R_MAX = 13;
/** The clear space left between two dots, which is also the width of a dot's halo on each side. */
const DOT_GAP = 3;
const HALO = DOT_GAP;
const MAX_MERGE_PASSES = 100;
const MAX_POINTS = 10_000;
const TWEEN_MS = 260;
const PULSE_MS = 1700;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** The visitors the map can place: a finite latitude and longitude, a known stage, at most `MAX_POINTS`. */
export function placeable(visitors) {
  const out = [];
  for (const v of Array.isArray(visitors) ? visitors : []) {
    if (!v || typeof v !== 'object') continue;
    if (v.lat == null || v.lon == null || v.lat === '' || v.lon === '') continue;
    const lat = Number(v.lat);
    const lon = Number(v.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    out.push({
      id: v.id ?? out.length,
      lat,
      lon,
      city: typeof v.city === 'string' ? v.city.trim() : '',
      country: typeof v.country === 'string' ? v.country.trim() : '',
      stage: STAGE_RANK[v.stage] != null ? v.stage : 'browsing',
    });
    if (out.length >= MAX_POINTS) break;
  }
  return out;
}

/**
 * Gather the points that fall in one `cell` (in the projection's own pixels)
 * into a dot. `base` holds each point's projected `[x, y]`. A dot is at the
 * mean of its points, shows the stage closest to paying, and names its
 * busiest place ("Frankfurt, DE") and how many other places it covers.
 */
export function cluster(points, base, cell) {
  const grid = new Map();
  points.forEach((p, i) => {
    const xy = base[i];
    if (!xy) return;
    const key = `${Math.floor(xy[0] / cell)}:${Math.floor(xy[1] / cell)}`;
    let c = grid.get(key);
    if (!c) { c = { key, sx: 0, sy: 0, count: 0, stage: 'browsing', stages: {}, places: new Map() }; grid.set(key, c); }
    c.sx += xy[0];
    c.sy += xy[1];
    c.count += 1;
    c.stages[p.stage] = (c.stages[p.stage] || 0) + 1;
    if (STAGE_RANK[p.stage] > STAGE_RANK[c.stage]) c.stage = p.stage;
    const place = [p.city, p.country].filter(Boolean).join(', ') || 'Unknown place';
    c.places.set(place, (c.places.get(place) || 0) + 1);
  });
  const out = [];
  for (const c of grid.values()) {
    const ranked = [...c.places.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    out.push({
      key: c.key,
      x: c.sx / c.count,
      y: c.sy / c.count,
      count: c.count,
      stage: c.stage,
      stages: c.stages,
      place: ranked[0][0],
      more: ranked.length - 1,
      places: ranked,
    });
  }
  return out.sort(byBusiest);
}

/** Busiest first, then by place name, so the order (and the keyboard's stepping) is the same on every frame. */
function byBusiest(a, b) {
  return b.count - a.count || (a.place < b.place ? -1 : a.place > b.place ? 1 : 0);
}

/** A dot's size in CSS pixels: `R_MIN` plus the rest of the way to `R_MAX` by the square root of its share of `busiest`. */
export function dotRadius(count, busiest = count) {
  const share = Math.min(1, Math.max(1, count) / Math.max(1, busiest));
  return R_MIN + (R_MAX - R_MIN) * Math.sqrt(share);
}

/** Fold dot `b` into dot `a`: the mean place weighted by visitors, the stage closest to paying, the places pooled. */
function absorb(a, b) {
  const total = a.count + b.count;
  a.x = (a.x * a.count + b.x * b.count) / total;
  a.y = (a.y * a.count + b.y * b.count) / total;
  if (!a.pooled) a.pooled = new Map(a.places);
  for (const [place, n] of b.places) a.pooled.set(place, (a.pooled.get(place) || 0) + n);
  for (const [stage, n] of Object.entries(b.stages)) a.stages[stage] = (a.stages[stage] || 0) + n;
  if (STAGE_RANK[b.stage] > STAGE_RANK[a.stage]) a.stage = b.stage;
  a.count = total;
}

/**
 * Join the dots of `cluster()` that would touch, so none covers another. `k` is
 * the zoom: a dot's `x` and `y` are in the projection's pixels and its radius in
 * screen pixels. Each dot is sized against the busiest (`dotRadius`), then the
 * busiest first takes in every dot whose circle comes within `DOT_GAP` of its
 * own, moving to the mean place of what it holds; because a join changes the
 * busiest and the sizes, this repeats until a pass joins nothing. A dot keeps
 * the key of the busiest dot it took in, and answers its `r`. The input is not
 * changed.
 */
export function merge(dots, k = 1) {
  let live = dots.map((d) => ({ ...d, stages: { ...d.stages }, places: d.places || [[d.place, d.count]], pooled: null }));
  const reach = 2 * R_MAX + DOT_GAP;
  for (let pass = 0; pass < MAX_MERGE_PASSES; pass += 1) {
    let top = 1;
    for (const d of live) if (d.count > top) top = d.count;
    const grid = new Map();
    for (const d of live) {
      d.r = dotRadius(d.count, top);
      d.sx = d.x * k;
      d.sy = d.y * k;
      const cell = `${Math.floor(d.sx / reach)}:${Math.floor(d.sy / reach)}`;
      const bucket = grid.get(cell);
      if (bucket) bucket.push(d); else grid.set(cell, [d]);
    }
    const taken = new Set();
    let joined = false;
    for (const a of [...live].sort(byBusiest)) {
      if (taken.has(a)) continue;
      let grew = true;
      while (grew) {
        grew = false;
        const cx = Math.floor(a.sx / reach);
        const cy = Math.floor(a.sy / reach);
        for (let gx = cx - 1; gx <= cx + 1; gx += 1) {
          for (let gy = cy - 1; gy <= cy + 1; gy += 1) {
            for (const b of grid.get(`${gx}:${gy}`) || []) {
              if (b === a || taken.has(b) || Math.hypot(a.sx - b.sx, a.sy - b.sy) >= a.r + b.r + DOT_GAP) continue;
              absorb(a, b);
              taken.add(b);
              a.sx = a.x * k;
              a.sy = a.y * k;
              grew = true;
              joined = true;
            }
          }
        }
      }
    }
    if (!joined) break;
    live = live.filter((d) => !taken.has(d));
    for (const d of live) {
      if (!d.pooled) continue;
      d.places = [...d.pooled.entries()].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1));
      d.place = d.places[0][0];
      d.more = d.places.length - 1;
      d.pooled = null;
    }
  }
  let top = 1;
  for (const d of live) if (d.count > top) top = d.count;
  for (const d of live) {
    d.r = dotRadius(d.count, top);
    delete d.sx;
    delete d.sy;
    delete d.pooled;
  }
  return live.sort(byBusiest);
}

/** The dots to draw at zoom `k`: the visitors grouped on the grid, then the dots that touch joined. */
export function arrange(points, base, k) {
  return merge(cluster(points, base, CELL_PX / k), k);
}

/** The words a dot says when pointed at or focused: "Frankfurt, DE" over "3 visitors". */
export function tipWords(c) {
  const where = c.more > 0 ? `${c.place} and ${c.more} more place${c.more === 1 ? '' : 's'}` : c.place;
  return { title: where, sub: `${num(c.count)} visitor${c.count === 1 ? '' : 's'}` };
}

let worldLoad = null;

/** The projection library, the TopoJSON reader and the country shapes, loaded once and only when a map mounts. */
function loadWorld() {
  if (!worldLoad) {
    worldLoad = Promise.all([
      import('../vendor/d3-geo.mjs'),
      import('../vendor/topojson-client.mjs'),
      fetch(new URL('../vendor/world-countries-110m.json', import.meta.url), { credentials: 'same-origin' }).then((res) => {
        if (!res.ok) throw new Error(`The world file answered ${res.status}`);
        return res.json();
      }),
    ]).then(([d3, topo, data]) => ({ d3, topo, data }));
    worldLoad.catch(() => { worldLoad = null; });
  }
  return worldLoad;
}

/** A CSS custom property's value as the stylesheet sets it; `fallback` when it is not set. */
function token(style, name, fallback) {
  return (style.getPropertyValue(name) || '').trim() || fallback;
}

/**
 * The map's engine: everything that moves lives here, outside the component's
 * state, so a drag or a pulse never re-renders the page. `hooks` are the
 * component's callbacks (`tip`, `zoomed`, `active`). Returns the commands the
 * buttons call and a `destroy`.
 */
function createEngine({ surface, baseCanvas, dotCanvas, world, hooks }) {
  const { d3, topo, data } = world;
  const land = topo.feature(data, data.objects.land);
  const borders = topo.mesh(data, data.objects.countries, (a, b) => a !== b);
  const graticule = d3.geoGraticule10();
  const projection = d3.geoNaturalEarth1();
  const baseCtx = baseCanvas.getContext('2d');
  const dotCtx = dotCanvas.getContext('2d');
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)');

  const style = getComputedStyle(surface);
  const colors = {
    land: token(style, '--mcsh-surface-input', '#1e1e1e'),
    border: token(style, '--mcsh-line-control', 'rgba(255,255,255,0.2)'),
    grid: token(style, '--mcsh-line', 'rgba(255,255,255,0.06)'),
    ring: token(style, '--mcsh-paper', '#060606'),
  };
  for (const stage of STAGES) colors[stage] = token(style, STAGE_TOKEN[stage], '#ffffff');

  let w = 0;
  let h = 0;
  let dpr = 1;
  let paths = null;
  let view = { k: 1, x: 0, y: 0 };
  let points = [];
  let base = [];
  let clusters = [];
  let hit = [];
  let hoverKey = null;
  let activeKey = null;
  let activeAt = null;
  let raf = 0;
  let dirtyBase = true;
  let dirtyDots = true;
  let onScreen = true;
  let tween = null;
  let drag = null;
  let pinch = null;
  // The dots regroup when the visitors or the size change, and when the zoom does, never when the map is dragged.
  let regroup = true;
  let gatheredK = 0;
  let tipDirty = false;
  // The first visitors frame themselves once; after the member has touched the view, it stays where they put it.
  let framed = false;
  let touched = false;
  const pointers = new Map();
  let lastZoomed = false;

  const motionOk = () => !(reduce && reduce.matches);
  const pulsing = () => motionOk() && onScreen && clusters.some((c) => PULSING.has(c.stage));

  function clampView(v) {
    const k = clamp(v.k, 1, K_MAX);
    return { k, x: clamp(v.x, w - w * k, 0), y: clamp(v.y, h - h * k, 0) };
  }

  function request() {
    if (!raf) raf = requestAnimationFrame(frame);
  }

  function invalidate(baseToo = false) {
    if (baseToo) { dirtyBase = true; tipDirty = true; }
    dirtyDots = true;
    request();
  }

  function setView(next, { animate = false } = {}) {
    const target = clampView(next);
    if (animate && motionOk()) {
      tween = { from: { ...view }, to: target, start: 0 };
    } else {
      tween = null;
      view = target;
    }
    announceZoom();
    invalidate(true);
  }

  function announceZoom() {
    const zoomed = (tween ? tween.to.k : view.k) > 1.02;
    if (zoomed !== lastZoomed) { lastZoomed = zoomed; hooks.zoomed(zoomed); }
  }

  function project() {
    paths = null;
    projection.fitExtent([[PAD, PAD], [Math.max(PAD + 1, w - PAD), Math.max(PAD + 1, h - PAD)]], { type: 'Sphere' });
    const path = d3.geoPath(projection);
    paths = { land: new Path2D(path(land)), borders: new Path2D(path(borders)), grid: new Path2D(path(graticule)) };
    base = points.map((p) => projection([p.lon, p.lat]));
    regroup = true;
  }

  function gather() {
    if (!regroup && view.k === gatheredK) return;
    regroup = false;
    gatheredK = view.k;
    clusters = arrange(points, base, view.k);
    // Dots regroup as the zoom changes, so a dot that was active or pointed at is found again by where it was.
    if (activeKey && !clusters.some((c) => c.key === activeKey)) {
      let near = null;
      let best = (CELL_PX * 2) / view.k;
      for (const c of clusters) {
        const d = activeAt ? Math.hypot(c.x - activeAt.x, c.y - activeAt.y) : Infinity;
        if (d < best) { best = d; near = c; }
      }
      if (near) {
        activeKey = near.key;
        activeAt = { x: near.x, y: near.y };
        hooks.active(tipWords(near));
        tipDirty = true;
      } else {
        activeKey = null;
        activeAt = null;
        hooks.active(null);
        if (!hoverKey) hooks.tip(null);
      }
    }
    if (hoverKey && !clusters.some((c) => c.key === hoverKey)) {
      hoverKey = null;
      if (!activeKey) hooks.tip(null);
    }
  }

  const screenOf = (c) => ({ x: c.x * view.k + view.x, y: c.y * view.k + view.y });

  function drawBase() {
    dirtyBase = false;
    baseCtx.setTransform(1, 0, 0, 1, 0, 0);
    baseCtx.clearRect(0, 0, baseCanvas.width, baseCanvas.height);
    if (!paths) return;
    baseCtx.setTransform(dpr * view.k, 0, 0, dpr * view.k, dpr * view.x, dpr * view.y);
    baseCtx.lineJoin = 'round';
    baseCtx.lineWidth = 0.5 / view.k;
    baseCtx.strokeStyle = colors.grid;
    baseCtx.stroke(paths.grid);
    baseCtx.fillStyle = colors.land;
    baseCtx.fill(paths.land);
    baseCtx.lineWidth = 0.75 / view.k;
    baseCtx.strokeStyle = colors.border;
    baseCtx.stroke(paths.borders);
  }

  function drawDots(now) {
    dirtyDots = false;
    gather();
    dotCtx.setTransform(1, 0, 0, 1, 0, 0);
    dotCtx.clearRect(0, 0, dotCanvas.width, dotCanvas.height);
    dotCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    hit = [];
    const phase = pulsing() ? (now % PULSE_MS) / PULSE_MS : 0;
    // Small dots go on top of big ones, so a lone visitor is never hidden under a crowd beside it.
    for (const c of [...clusters].reverse()) {
      const { x, y } = screenOf(c);
      const r = c.r;
      if (x < -r - 20 || y < -r - 20 || x > w + r + 20 || y > h + r + 20) continue;
      hit.push({ key: c.key, x, y, r, c });
      const color = colors[c.stage];
      const live = PULSING.has(c.stage);
      if (live && motionOk()) {
        dotCtx.globalAlpha = 0.5 * (1 - phase);
        dotCtx.strokeStyle = color;
        dotCtx.lineWidth = 2;
        dotCtx.beginPath();
        dotCtx.arc(x, y, r + phase * 14, 0, Math.PI * 2);
        dotCtx.stroke();
      }
      dotCtx.globalAlpha = 0.14;
      dotCtx.fillStyle = color;
      dotCtx.beginPath();
      dotCtx.arc(x, y, r + HALO, 0, Math.PI * 2);
      dotCtx.fill();
      dotCtx.globalAlpha = 0.92;
      dotCtx.beginPath();
      dotCtx.arc(x, y, r, 0, Math.PI * 2);
      dotCtx.fill();
      dotCtx.globalAlpha = 1;
      dotCtx.lineWidth = 1.5;
      dotCtx.strokeStyle = colors.ring;
      dotCtx.stroke();
      if (live && !motionOk()) {
        dotCtx.strokeStyle = color;
        dotCtx.lineWidth = 2;
        dotCtx.beginPath();
        dotCtx.arc(x, y, r + 5, 0, Math.PI * 2);
        dotCtx.stroke();
      }
      if (c.key === hoverKey || c.key === activeKey) {
        dotCtx.strokeStyle = colors.purchased;
        dotCtx.lineWidth = 2;
        dotCtx.beginPath();
        dotCtx.arc(x, y, r + 3, 0, Math.PI * 2);
        dotCtx.stroke();
      }
    }
    dotCtx.globalAlpha = 1;
    if (tipDirty) {
      tipDirty = false;
      const key = activeKey || hoverKey;
      if (key) showTip(hit.find((t) => t.key === key) || null);
    }
  }

  function frame(now) {
    raf = 0;
    if (tween) {
      if (!tween.start) tween.start = now;
      const t = clamp((now - tween.start) / TWEEN_MS, 0, 1);
      const e = 1 - (1 - t) ** 3;
      view = {
        k: tween.from.k * (tween.to.k / tween.from.k) ** e,
        x: tween.from.x + (tween.to.x - tween.from.x) * e,
        y: tween.from.y + (tween.to.y - tween.from.y) * e,
      };
      dirtyBase = true;
      dirtyDots = true;
      if (t >= 1) { view = tween.to; tween = null; }
    }
    if (dirtyBase) drawBase();
    if (dirtyDots || pulsing()) drawDots(now);
    if (tween || (pulsing() && !document.hidden)) request();
  }

  function size() {
    const rect = surface.getBoundingClientRect();
    const nw = Math.max(1, Math.round(rect.width));
    const nh = Math.max(1, Math.round(rect.height));
    const nd = Math.min(2, window.devicePixelRatio || 1);
    if (nw === w && nh === h && nd === dpr) return;
    const sx = w ? nw / w : 1;
    const sy = h ? nh / h : 1;
    w = nw;
    h = nh;
    dpr = nd;
    for (const canvas of [baseCanvas, dotCanvas]) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    view = clampView({ k: view.k, x: view.x * sx, y: view.y * sy });
    tween = null;
    project();
    invalidate(true);
  }

  // --- the view ----------------------------------------------------------------

  function zoomAt(cx, cy, factor, { animate = false } = {}) {
    touched = true;
    const k = clamp(view.k * factor, 1, K_MAX);
    const real = k / view.k;
    setView({ k, x: cx - (cx - view.x) * real, y: cy - (cy - view.y) * real }, { animate });
  }

  function fitWorld() {
    touched = true;
    setView({ k: 1, x: 0, y: 0 }, { animate: true });
  }

  function fitVisitors() {
    touched = true;
    const pts = base.filter(Boolean);
    if (!pts.length) { fitWorld(); return; }
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    const spanX = Math.max(x1 - x0, w * 0.1);
    const spanY = Math.max(y1 - y0, h * 0.1);
    const k = clamp(0.8 * Math.min(w / spanX, h / spanY), 1, K_MAX);
    const mx = (x0 + x1) / 2;
    const my = (y0 + y1) / 2;
    setView({ k, x: w / 2 - mx * k, y: h / 2 - my * k }, { animate: true });
  }

  function bringIntoView(c) {
    const { x, y } = screenOf(c);
    const margin = 48;
    if (x > margin && x < w - margin && y > margin && y < h - margin) return;
    setView({ k: view.k, x: view.x + (w / 2 - x), y: view.y + (h / 2 - y) }, { animate: true });
  }

  // --- pointing ------------------------------------------------------------------

  function nearest(px, py) {
    let best = null;
    let bestD = Infinity;
    for (const t of hit) {
      const d = Math.hypot(px - t.x, py - t.y);
      if (d <= Math.max(t.r, 8) + 4 && d < bestD) { best = t; bestD = d; }
    }
    return best;
  }

  function showTip(t) {
    if (!t) { hooks.tip(null); return; }
    hooks.tip({ x: t.x, y: t.y, r: t.r, ...tipWords(t.c), w, h });
  }

  function hover(t) {
    const key = t ? t.key : null;
    if (key === hoverKey) return;
    hoverKey = key;
    showTip(t);
    invalidate();
  }

  const local = (e) => {
    const rect = surface.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  function onDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    touched = true;
    const p = local(e);
    pointers.set(e.pointerId, p);
    try { surface.setPointerCapture(e.pointerId); } catch { /* the pointer is gone already */ }
    tween = null;
    if (pointers.size === 1) {
      drag = { x: p.x, y: p.y, view: { ...view }, moved: false, type: e.pointerType };
      pinch = null;
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), view: { ...view }, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      drag = null;
    }
    surface.classList.add('is-grabbing');
  }

  function onMove(e) {
    const p = local(e);
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, p);
    if (pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const k = clamp(pinch.view.k * (dist / pinch.dist), 1, K_MAX);
      const real = k / pinch.view.k;
      setView({ k, x: cx - (pinch.cx - pinch.view.x) * real, y: cy - (pinch.cy - pinch.view.y) * real });
      return;
    }
    if (drag && pointers.has(e.pointerId)) {
      const dx = p.x - drag.x;
      const dy = p.y - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) > 4) { drag.moved = true; hover(null); }
      if (drag.moved) setView({ k: view.k, x: drag.view.x + dx, y: drag.view.y + dy });
      return;
    }
    if (e.pointerType === 'mouse') hover(nearest(p.x, p.y));
  }

  function onUp(e) {
    const p = local(e);
    const wasTap = drag && !drag.moved && pointers.size === 1;
    const type = drag?.type;
    pointers.delete(e.pointerId);
    try { surface.releasePointerCapture(e.pointerId); } catch { /* released with the pointer */ }
    if (pointers.size < 2) pinch = null;
    if (pointers.size === 1) {
      const [rest] = [...pointers.values()];
      drag = { x: rest.x, y: rest.y, view: { ...view }, moved: true, type };
    }
    if (pointers.size === 0) {
      drag = null;
      surface.classList.remove('is-grabbing');
    }
    // A finger has no hover: a tap on a dot shows its words, a tap elsewhere clears them.
    if (wasTap && type !== 'mouse') {
      const t = nearest(p.x, p.y);
      hoverKey = t ? t.key : null;
      showTip(t);
      invalidate();
    }
  }

  function onCancel(e) {
    pointers.delete(e.pointerId);
    try { surface.releasePointerCapture(e.pointerId); } catch { /* released with the pointer */ }
    pinch = null;
    drag = null;
    pointers.clear();
    surface.classList.remove('is-grabbing');
  }

  function onLeave(e) {
    if (e.pointerType === 'mouse' && !pointers.size) hover(null);
  }

  function onWheel(e) {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    touched = true;
    const p = local(e);
    const step = Math.abs(e.deltaY) < 50 ? 0.01 : 0.0018;
    zoomAt(p.x, p.y, Math.exp(-e.deltaY * step));
  }

  // --- keyboard ---------------------------------------------------------------------

  function activate(key) {
    activeKey = key;
    const c = clusters.find((x) => x.key === key);
    activeAt = c ? { x: c.x, y: c.y } : null;
    if (c) {
      bringIntoView(c);
      const s = screenOf(c);
      hooks.active(tipWords(c));
      showTip({ x: s.x, y: s.y, r: c.r, c });
    } else {
      hooks.active(null);
      showTip(null);
    }
    invalidate();
  }

  function step(delta) {
    if (!clusters.length) return;
    const at = clusters.findIndex((c) => c.key === activeKey);
    const next = at < 0 ? (delta > 0 ? 0 : clusters.length - 1) : (at + delta + clusters.length) % clusters.length;
    activate(clusters[next].key);
  }

  function onKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key;
    if (key === 'ArrowRight' || key === 'ArrowDown') step(1);
    else if (key === 'ArrowLeft' || key === 'ArrowUp') step(-1);
    else if (key === '+' || key === '=') zoomAt(w / 2, h / 2, 1.5, { animate: true });
    else if (key === '-' || key === '_') zoomAt(w / 2, h / 2, 1 / 1.5, { animate: true });
    else if (key === '0') fitWorld();
    else if (key === 'f' || key === 'F') fitVisitors();
    else if (key === 'Escape' && activeKey) { activeKey = null; activeAt = null; hooks.active(null); showTip(null); invalidate(); }
    else return;
    e.preventDefault();
  }

  function onFocus() {
    if (!activeKey && clusters.length && !surface.matches(':hover')) activate(clusters[0].key);
  }

  function onBlur() {
    if (activeKey) { activeKey = null; activeAt = null; hooks.active(null); showTip(null); invalidate(); }
  }

  // --- wiring -----------------------------------------------------------------------

  surface.addEventListener('pointerdown', onDown);
  surface.addEventListener('pointermove', onMove);
  surface.addEventListener('pointerup', onUp);
  surface.addEventListener('pointercancel', onCancel);
  surface.addEventListener('pointerleave', onLeave);
  surface.addEventListener('wheel', onWheel, { passive: false });
  surface.addEventListener('keydown', onKey);
  surface.addEventListener('focus', onFocus);
  surface.addEventListener('blur', onBlur);
  const resizer = typeof ResizeObserver === 'function' ? new ResizeObserver(size) : null;
  resizer?.observe(surface);
  const watcher = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => { onScreen = entries[entries.length - 1].isIntersecting; if (onScreen) invalidate(); })
    : null;
  watcher?.observe(surface);
  const onMotion = () => invalidate();
  reduce?.addEventListener?.('change', onMotion);
  const onVisible = () => { if (!document.hidden) invalidate(); };
  document.addEventListener('visibilitychange', onVisible);
  size();

  return {
    setVisitors(list) {
      points = placeable(list);
      base = points.map((p) => projection([p.lon, p.lat]));
      regroup = true;
      invalidate(true);
      if (!framed && !touched && base.some(Boolean)) {
        framed = true;
        fitVisitors();
        touched = false;
      }
    },
    zoomBy(factor) { zoomAt(w / 2, h / 2, factor, { animate: true }); },
    world: fitWorld,
    fit: fitVisitors,
    destroy() {
      cancelAnimationFrame(raf);
      raf = 0;
      surface.removeEventListener('pointerdown', onDown);
      surface.removeEventListener('pointermove', onMove);
      surface.removeEventListener('pointerup', onUp);
      surface.removeEventListener('pointercancel', onCancel);
      surface.removeEventListener('pointerleave', onLeave);
      surface.removeEventListener('wheel', onWheel);
      surface.removeEventListener('keydown', onKey);
      surface.removeEventListener('focus', onFocus);
      surface.removeEventListener('blur', onBlur);
      resizer?.disconnect();
      watcher?.disconnect();
      reduce?.removeEventListener?.('change', onMotion);
      document.removeEventListener('visibilitychange', onVisible);
    },
  };
}

/** "Map with 26 visitors right now": the map's name for a screen reader. */
export const mapName = (total) => `Map with ${num(total)} visitor${Number(total) === 1 ? '' : 's'} right now`;

/**
 * The map. `visitors` is the `visitors` list of `GET staff/live`; `total` is
 * the count to announce (every visitor, also the ones with no place on the
 * map); `empty` is the sentence laid over the map when nobody is on, or
 * nothing to leave the map bare.
 */
export function LiveMap({ visitors, total, empty = '' }) {
  const surface = useRef(null);
  const baseCanvas = useRef(null);
  const dotCanvas = useRef(null);
  const engine = useRef(null);
  const latest = useRef(visitors);
  latest.current = visitors;
  const [status, setStatus] = useState('loading');
  const [attempt, setAttempt] = useState(0);
  const [tip, setTip] = useState(null);
  const [zoomed, setZoomed] = useState(false);
  const [heard, setHeard] = useState('');

  useEffect(() => {
    let alive = true;
    let made = null;
    setStatus('loading');
    loadWorld().then((world) => {
      if (!alive || !surface.current) return;
      made = createEngine({
        surface: surface.current,
        baseCanvas: baseCanvas.current,
        dotCanvas: dotCanvas.current,
        world,
        hooks: {
          tip: (t) => { if (alive) setTip(t); },
          zoomed: (z) => { if (alive) setZoomed(z); },
          active: (words) => { if (alive) setHeard(words ? `${words.title}, ${words.sub}` : ''); },
        },
      });
      engine.current = made;
      made.setVisitors(latest.current);
      setStatus('ready');
    }).catch(() => { if (alive) setStatus('failed'); });
    return () => {
      alive = false;
      made?.destroy();
      engine.current = null;
    };
  }, [attempt]);

  useEffect(() => {
    engine.current?.setVisitors(visitors);
  }, [visitors, status]);

  const call = useCallback((name, ...args) => engine.current?.[name]?.(...args), []);
  const ready = status === 'ready';
  const name = mapName(total ?? (Array.isArray(visitors) ? visitors.length : 0));
  const tipStyle = tip ? `--tip-x:${Math.round(tip.x)}px;--tip-y:${Math.round(tip.y)}px;--tip-r:${Math.round(tip.r)}px` : undefined;

  return html`
    <div class="mcsh-staff-map" data-state=${status}>
      <div
        ref=${surface}
        class=${cx('mcsh-staff-map__surface', zoomed && 'is-zoomed')}
        role="img"
        tabindex=${ready ? '0' : '-1'}
        aria-label=${name}
        aria-describedby="staff-map-note"
      >
        <canvas ref=${baseCanvas} class="mcsh-staff-map__canvas" aria-hidden="true"></canvas>
        <canvas ref=${dotCanvas} class="mcsh-staff-map__canvas mcsh-staff-map__canvas--dots" aria-hidden="true"></canvas>
        ${tip && html`
          <div class=${cx('mcsh-staff-map__tip', tip.x > tip.w * 0.7 && 'is-left', tip.x < tip.w * 0.15 && 'is-right', tip.y - tip.r < 64 && 'is-below')} style=${tipStyle} aria-hidden="true">
            <strong>${tip.title}</strong>
            <span>${tip.sub}</span>
          </div>
        `}
      </div>
      <p id="staff-map-note" class="mcsh-sr-only">The table of visitors below lists everyone on the map. With the map focused, the arrow keys step through the dots, plus and minus zoom, 0 shows the world and F fits the visitors.</p>
      <p class="mcsh-sr-only" role="status" aria-live="polite">${heard}</p>
      ${status === 'loading' && html`<div class="mcsh-staff-map__veil mcsh-skel" aria-hidden="true"></div>`}
      ${status === 'failed' && html`
        <div class="mcsh-staff-map__veil mcsh-staff-map__veil--note" role="alert">
          <p>The map could not load. The table below lists every visitor.</p>
          <${Button} size="sm" icon="refresh-cw" onClick=${() => setAttempt((n) => n + 1)}>Try again<//>
        </div>
      `}
      ${ready && empty && html`
        <div class="mcsh-staff-map__veil mcsh-staff-map__veil--note">
          <span class="mcsh-staff-map__veil-icon"><${Icon} name="globe" size=${20} /></span>
          <p>${empty}</p>
        </div>
      `}
      <div class="mcsh-staff-map__controls" role="group" aria-label="Map view">
        <${Button} size="sm" variant="ghost" onClick=${() => call('world')} disabled=${!ready}>World<//>
        <${Button} size="sm" variant="ghost" onClick=${() => call('fit')} disabled=${!ready}>Fit<//>
        <${Button} size="sm" variant="ghost" icon="minus" iconOnly label="Zoom out" onClick=${() => call('zoomBy', 1 / 1.6)} disabled=${!ready} />
        <${Button} size="sm" variant="ghost" icon="plus" iconOnly label="Zoom in" onClick=${() => call('zoomBy', 1.6)} disabled=${!ready} />
      </div>
    </div>
  `;
}
