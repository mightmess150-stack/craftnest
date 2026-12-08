/**
 * The Minecraft server icon: what the Server icon row needs from the browser.
 *
 * The API owns the conversion (decoding, orientation, transparency and the
 * exact 64×64 PNG the game accepts), so the preview a customer approves is
 * the file that lands on the server. The browser does the two things the API
 * cannot: rasterise an SVG (Pillow does not read SVG; Chrome does) and turn
 * the current icon's data URI back into a file for the "fix it" path.
 *
 * Failures carry a `code` rather than a sentence; the row and the staff panel
 * turn codes into words.
 */
import { api } from '../api.js';

export const SERVER_ICON_SIZE = 64;
export const SERVER_ICON_MAX_BYTES = 10 * 1024 * 1024;
export const SERVER_ICON_ACCEPT = [
  'image/*', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tif', '.tiff',
  '.ico', '.tga', '.svg',
].join(',');

export const FIT_MODES = ['cover', 'contain', 'stretch'];

/** Rasterised SVGs are this many pixels on the long side before upload: far
 *  more than the icon needs, small enough that the PNG stays tiny. */
const SVG_RASTER_SIZE = 512;

export class ServerIconFileError extends Error {
  constructor(code, extra = {}) {
    super(code);
    this.code = code;
    this.extra = extra;
  }
}

export const serverIconApi = {
  get(uuid) { return api.get(`portal/servers/${uuid}/server-icon`); },
  preview(uuid, file) {
    const form = new FormData();
    form.append('file', file, file.name || 'icon');
    return api.upload(`portal/servers/${uuid}/server-icon/preview`, form);
  },
  save(uuid, file, fit = 'cover') {
    const form = new FormData();
    form.append('file', file, file.name || 'icon');
    form.append('fit', fit);
    return api.upload(`portal/servers/${uuid}/server-icon`, form);
  },
  remove(uuid) { return api.delete(`portal/servers/${uuid}/server-icon`); },
};

export function isSvgFile(file) {
  if (!file) return false;
  const type = String(file.type || '').toLowerCase();
  const name = String(file.name || '').toLowerCase();
  return type === 'image/svg+xml' || name.endsWith('.svg') || name.endsWith('.svgz');
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new ServerIconFileError('svg_undrawable'));
    img.src = src;
  });
}

function dimension(svg, attribute) {
  const raw = String(svg.getAttribute(attribute) || '').trim();
  if (!raw || raw.endsWith('%')) return 0;
  const value = parseFloat(raw);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * An SVG as a transparent PNG file, drawn by the browser.
 *
 * The aspect ratio comes from width/height, then the viewBox, then square;
 * explicit pixel dimensions are written back so the image element has a definite
 * size in every browser (an SVG with only a viewBox reports 0×0 in some).
 * Loaded from a data URI, which the storefront CSP allows for images and
 * which keeps the canvas untainted so it can be exported.
 */
export async function rasterizeSvg(file, size = SVG_RASTER_SIZE) {
  const text = await file.text();
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) {
    throw new ServerIconFileError('svg_unreadable');
  }
  let width = dimension(svg, 'width');
  let height = dimension(svg, 'height');
  const viewBox = String(svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const hasViewBox = viewBox.length === 4 && viewBox.every(Number.isFinite) && viewBox[2] > 0 && viewBox[3] > 0;
  if (!(width > 0 && height > 0)) {
    if (hasViewBox) {
      [width, height] = [viewBox[2], viewBox[3]];
    } else {
      width = 1;
      height = 1;
    }
  }
  if (!hasViewBox) svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const scale = size / Math.max(width, height);
  const outW = Math.max(1, Math.round(width * scale));
  const outH = Math.max(1, Math.round(height * scale));
  svg.setAttribute('width', String(outW));
  svg.setAttribute('height', String(outH));
  const serialized = new XMLSerializer().serializeToString(svg);
  const img = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(serialized)}`);
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  canvas.getContext('2d').drawImage(img, 0, 0, outW, outH);
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new ServerIconFileError('svg_undrawable'))), 'image/png');
  });
  const base = String(file.name || 'icon').replace(/\.svgz?$/i, '');
  return new File([blob], `${base}.png`, { type: 'image/png' });
}

/**
 * The file to send: the pick itself, or its PNG rendering for an SVG. The
 * size check is here so a 200 MB pick is refused before any upload starts;
 * the API enforces the same limit.
 */
export async function prepareIconFile(file) {
  if (!file) throw new ServerIconFileError('no_file');
  if (file.size > SERVER_ICON_MAX_BYTES) {
    throw new ServerIconFileError('too_large', { size: Math.round(file.size / (1024 * 1024)) });
  }
  if (isSvgFile(file)) return rasterizeSvg(file);
  return file;
}

/** A data URI back into a File, for re-uploading the icon already on disk. */
export function dataUriToFile(uri, name = 'server-icon.png') {
  const [head, payload = ''] = String(uri || '').split(',', 2);
  const mime = /^data:([^;,]+)/.exec(head)?.[1] || 'application/octet-stream';
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new File([bytes], name, { type: mime });
}

/** Pick the first image out of a drop or paste, if there is one. */
export function imageFileFrom(dataTransfer) {
  const files = Array.from(dataTransfer?.files || []);
  if (!files.length) return null;
  return files.find((f) => String(f.type || '').startsWith('image/') || isSvgFile(f)) || files[0];
}
