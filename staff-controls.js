/**
 * The staff console's controls: buttons, text boxes, switches, and the small
 * parts (copy affordances, id chips, key caps, usage meters, thumbnails) that
 * sit inside cells and facts. Everything here is a thin wrapper over the storefront's own
 * classes (`.mcsh-btn*`, `.mcsh-input`, the settings switch) so a kit button and
 * a hand-written one look the same while the pages migrate.
 *
 * Nothing in this module imports the rest of the kit, so `staff-menu.js` and
 * `staff-dialog.js` can build on it without a cycle. Pages import from
 * `components/staff-ui.js`, which re-exports all of it.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useId, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { navigate, prefetchRoute } from '../router.js';
import { showToast } from './toast.js';

const html = htm.bind(h);

/** Join class names, dropping the falsy ones. */
export function cx(...parts) {
  return parts.filter((p) => typeof p === 'string' && p.trim()).join(' ').trim();
}

/** An icon name or a ready node. */
export function iconNode(icon, size = 16) {
  if (!icon) return null;
  return typeof icon === 'string' ? html`<${Icon} name=${icon} size=${size} />` : icon;
}

/** A count for a chip, tab or toolbar: grouped when numeric, nothing when not. */
export function countText(value) {
  const n = typeof value === 'number' ? value : (value === '' || value == null ? NaN : Number(value));
  return Number.isFinite(n) ? n.toLocaleString('en-US') : '';
}

// --- navigation ---------------------------------------------------------------

/** A click handler that routes in-app, leaving modifier and middle clicks to the browser. */
export function go(href) {
  return (e) => {
    if (e && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button === 1)) return;
    e?.preventDefault();
    navigate(href);
  };
}

export function Link({ href, children, class: cls = '', title, ...rest }) {
  return html`<a ...${rest} class=${cls} href=${href} title=${title} onMouseEnter=${() => prefetchRoute(href)} onClick=${go(href)}>${children}</a>`;
}

const isExternal = (href) => /^(https?:)?\/\//i.test(href) || /^(mailto|tel):/i.test(href);

// --- buttons --------------------------------------------------------------------

const VARIANTS = new Set(['accent', 'ghost', 'outline', 'danger', 'quiet', 'warn', 'glass']);

/**
 * `variant` is one of the storefront's `.mcsh-btn-*` looks; `ghost` is the
 * default because most of a console's buttons are not the primary one.
 * `icon` / `iconRight` take an icon name or a node. `iconOnly` hides the text
 * and needs `label`, which becomes the tooltip and the accessible name.
 * `href` renders a real anchor with the same look (in-app unless it is an
 * absolute URL); `loading` shows a spinner and disables the control.
 */
export function Button({
  children, variant = 'ghost', size = 'md', icon, iconRight, iconOnly = false, label, href, external = false,
  loading = false, disabled = false, type = 'button', onClick, title, block = false, class: cls = '', ...rest
}) {
  const v = VARIANTS.has(variant) ? variant : 'ghost';
  const px = size === 'sm' ? 14 : size === 'lg' ? 18 : 16;
  const classes = cx(
    'mcsh-btn', `mcsh-btn-${v}`, 'mcsh-staff-btn',
    size === 'sm' && 'mcsh-btn--sm', size === 'lg' && 'mcsh-btn--lg',
    iconOnly && 'is-icon', block && 'mcsh-btn--block', loading && 'is-loading', cls,
  );
  const lead = loading
    ? html`<span class="mcsh-spinner mcsh-spinner--sm mcsh-staff-btn__spin" aria-hidden="true"></span>`
    : iconNode(icon, px);
  const hasText = !iconOnly && children != null && children !== false && children !== '';
  const content = html`${lead}${hasText && html`<span class="mcsh-staff-btn__text">${children}</span>`}${!iconOnly && iconNode(iconRight, px)}`;
  const tip = iconOnly ? (title || label) : title;
  const aria = iconOnly ? label : rest['aria-label'];
  if (href) {
    const ext = external || isExternal(href);
    const off = disabled || loading;
    const onAnchor = (e) => {
      if (off) { e.preventDefault(); return; }
      onClick?.(e);
      if (!ext && !e.defaultPrevented) go(href)(e);
    };
    return html`
      <a ...${rest} class=${classes} href=${href} title=${tip} aria-label=${aria} aria-disabled=${off ? 'true' : undefined}
        target=${ext ? '_blank' : undefined} rel=${ext ? 'noopener' : undefined}
        onMouseEnter=${ext ? undefined : () => prefetchRoute(href)} onClick=${onAnchor}>${content}</a>
    `;
  }
  return html`
    <button ...${rest} type=${type} class=${classes} disabled=${disabled || loading} aria-busy=${loading ? 'true' : undefined}
      title=${tip} aria-label=${aria} onClick=${onClick}>${content}</button>
  `;
}

/** A button that is only an icon. `label` is required: it is the tooltip and the name. */
export function IconButton({ icon, label, variant = 'quiet', size = 'sm', ...props }) {
  return html`<${Button} ...${props} icon=${icon} iconOnly label=${label} variant=${variant} size=${size} />`;
}

// --- small parts ---------------------------------------------------------------------

/** A key cap. `keys="g+c"` or `keys={['g', 'c']}` draws a sequence. */
export function Kbd({ children, keys }) {
  if (!keys) return html`<kbd class="mcsh-staff-kbd">${children}</kbd>`;
  const list = Array.isArray(keys) ? keys : String(keys).split('+');
  return html`<span class="mcsh-staff-kbd-group">${list.map((k, i) => html`${i > 0 && html`<span class="mcsh-staff-kbd-plus" aria-hidden="true">+</span>`}<kbd key=${i} class="mcsh-staff-kbd">${k}</kbd>`)}</span>`;
}

/**
 * Copies `value`; the icon turns into a check for a moment. There is no toast
 * on success, because the check is the answer. When the clipboard is blocked,
 * a toast says what to do instead.
 */
export function CopyButton({ value, text, label = 'Copy', size = 'sm', iconOnly = true, variant = 'quiet', title, class: cls = '' }) {
  const payload = value ?? text;
  const [done, setDone] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async (e) => {
    e?.stopPropagation();
    try {
      await navigator.clipboard.writeText(String(payload ?? ''));
      setDone(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setDone(false), 1400);
    } catch {
      showToast('The browser blocked the clipboard. Select the text and copy it', 'error');
    }
  };
  return html`
    <${Button} size=${size} variant=${variant} icon=${done ? 'check' : 'copy'} iconOnly=${iconOnly}
      label=${done ? 'Copied' : label} title=${title} onClick=${copy} class=${cx('mcsh-staff-copy-btn', done && 'is-done', cls)}>${done ? 'Copied' : label}<//>
  `;
}

/** An inline value with a copy control after it: ids, tokens, hostnames. Truncates; the full text is the tooltip. */
export function CopyText({ value, children, mono = true, label = 'Copy', class: cls = '' }) {
  if (value == null || value === '') return html`<span class="mcsh-quiet">—</span>`;
  return html`
    <span class=${cx('mcsh-staff-copy', mono && 'is-mono', cls)}>
      <span class="mcsh-staff-copy__text" title=${String(value)}>${children ?? value}</span>
      <${CopyButton} value=${value} label=${label} />
    </span>
  `;
}

/** A tiny id in a chip: #1234, a short uuid. `copy` adds the copy control. */
export function IdChip({ value, prefix = '#', title, copy = false }) {
  if (value == null || value === '') return html`<span class="mcsh-quiet">—</span>`;
  const text = `${prefix}${value}`;
  const chip = html`<span class="mcsh-staff-id" title=${title ?? text}>${text}</span>`;
  if (!copy) return chip;
  return html`<span class="mcsh-staff-copy is-mono">${chip}<${CopyButton} value=${String(value)} label=${`Copy ${text}`} /></span>`;
}

/**
 * A usage bar on the dashboard's `.mcsh-bar`. `value` out of `max`, or a
 * 0–100 percentage when `max` is omitted; the fill turns warn and danger at
 * the thresholds.
 */
export function Meter({ value = 0, max, warn = 75, danger = 90, label, tone, class: cls = '' }) {
  const v = Number(value);
  const m = Number(max);
  const raw = max != null ? (Number.isFinite(v) && m > 0 ? (v / m) * 100 : 0) : v;
  const pct = Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) : 0;
  const t = tone || (pct >= danger ? 'danger' : pct >= warn ? 'warn' : 'accent');
  const rounded = Math.round(pct);
  return html`
    <div class=${cx('mcsh-bar', 'mcsh-staff-meter', `is-${t}`, cls)} role="progressbar" aria-valuenow=${rounded} aria-valuemin="0" aria-valuemax="100"
      aria-label=${label} title=${label ? `${label}: ${rounded}%` : `${rounded}%`} style=${`--staff-meter:${pct}%`}><span></span></div>
  `;
}

/** The box a `Thumb` fits its picture into, in px; `.mcsh-staff-thumb` draws the same box. */
const THUMB_BOX = [64, 48];

/**
 * A picture in a list cell, fitted inside a 64 × 48 box with its own shape
 * kept. `width` and `height` are the picture's own; the `<img>` gets the
 * fitted size, so the row holds its height before the file arrives and a
 * page without the box's rule still shows it undistorted. `href` makes it a
 * link to the full picture in a new tab, and `label` names that link (or the
 * picture, when there is no link). Without a `src`, or once the file fails to
 * load, it is the same box holding `icon`.
 */
export function Thumb({ src, href, width, height, label = '', title, icon = 'image', class: cls = '' }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [src]);
  const w = Number(width);
  const h = Number(height);
  const known = Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0;
  const scale = known ? Math.min(THUMB_BOX[0] / w, THUMB_BOX[1] / h, 1) : 1;
  const fw = known ? Math.max(1, Math.round(w * scale)) : THUMB_BOX[0];
  const fh = known ? Math.max(1, Math.round(h * scale)) : THUMB_BOX[1];
  if (!src || failed) {
    return html`
      <span class=${cx('mcsh-staff-thumb', 'is-empty', cls)} role=${label ? 'img' : undefined} aria-label=${label || undefined} title=${title ?? (label || undefined)}>
        ${iconNode(icon, 18)}
      </span>
    `;
  }
  const img = html`<img src=${src} alt=${href ? '' : label} width=${fw} height=${fh} loading="lazy" decoding="async" onError=${() => setFailed(true)} />`;
  if (!href) return html`<span class=${cx('mcsh-staff-thumb', cls)} title=${title}>${img}</span>`;
  return html`
    <a class=${cx('mcsh-staff-thumb', cls)} href=${href} target="_blank" rel="noopener" aria-label=${label || 'Open the picture in a new tab'} title=${title ?? (label || undefined)}>${img}</a>
  `;
}

// --- text boxes and switches ----------------------------------------------------------

/**
 * `onChange(value)` receives the text, as every other kit control does;
 * `onInput(event)` is there for a page that wants the event. `size="sm"` is
 * the toolbar height. `invalid` paints the danger ring; `Field` sets it from
 * `error` on its own.
 */
export function TextInput({ value, onChange, onInput, type = 'text', placeholder, maxlength, size, mono = false, invalid = false, disabled = false, class: cls = '', ...rest }) {
  const handler = onInput || (onChange ? (e) => onChange(e.target.value, e) : undefined);
  const inputmode = rest.inputmode || rest.inputMode
    || (type === 'number' ? (String(rest.step || '').includes('.') || rest.step === 'any' ? 'decimal' : 'numeric') : undefined);
  return html`
    <input ...${rest} type=${type} inputmode=${inputmode} maxlength=${maxlength} value=${value} placeholder=${placeholder} disabled=${disabled}
      aria-invalid=${invalid ? 'true' : rest['aria-invalid']} onInput=${handler}
      class=${cx('mcsh-input', 'mcsh-staff-input', size === 'sm' && 'mcsh-input--sm mcsh-staff-input--sm', mono && 'mcsh-mono', invalid && 'is-invalid', cls)} />
  `;
}

/**
 * Controlled with `value`, uncontrolled without it. `value` is left off the
 * element when it is undefined: a textarea handed `value={undefined}` is reset
 * to empty on every render by preact/compat, which loses what the person typed
 * in any dialog that re-renders.
 */
export function TextArea({ value, onChange, onInput, rows = 3, placeholder, maxlength, mono = false, invalid = false, disabled = false, class: cls = '', ...rest }) {
  const handler = onInput || (onChange ? (e) => onChange(e.target.value, e) : undefined);
  const controlled = value === undefined ? {} : { value };
  return html`
    <textarea ...${rest} ...${controlled} rows=${rows} maxlength=${maxlength} placeholder=${placeholder} disabled=${disabled}
      aria-invalid=${invalid ? 'true' : rest['aria-invalid']} onInput=${handler}
      class=${cx('mcsh-input', 'mcsh-staff-input', 'mcsh-staff-textarea', mono && 'mcsh-mono', invalid && 'is-invalid', cls)}>${value}</textarea>
  `;
}

/** The console's one checkbox. `onChange(checked)`; `label` wraps it in the clickable row. */
export function Checkbox({ checked, onChange, label, description, disabled = false, indeterminate = false, class: cls = '', ...rest }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = Boolean(indeterminate);
  }, [indeterminate]);
  const box = html`<input ...${rest} ref=${ref} type="checkbox" checked=${checked} disabled=${disabled} onChange=${(e) => onChange?.(e.target.checked, e)} />`;
  if (!label) return box;
  return html`
    <label class=${cx('mcsh-staff-check', description && 'mcsh-staff-check--desc', disabled && 'is-disabled', cls)}>
      ${box}
      <span class="mcsh-staff-check__text">${label}${description && html`<small>${description}</small>`}</span>
    </label>
  `;
}

/**
 * The settings page's switch. Alone it is the pill with its knob and the word
 * On/Off; with `label` (and `description`) it is the whole settings row, copy
 * on the left and the switch on the right. The row is a `<label>` for the
 * switch: the copy names it (a switch called "On" says nothing) and a click
 * anywhere on the row flips it, as a Checkbox row does.
 */
export function Toggle({ checked, onChange, label, description, disabled = false, words = true, onText = 'On', offText = 'Off', id, class: cls = '', ...rest }) {
  const on = Boolean(checked);
  const auto = useId();
  const rowed = Boolean(label || description);
  const btnId = id || (rowed ? `staff-switch-${auto}` : undefined);
  const named = rowed && label && !rest['aria-label'] && !rest['aria-labelledby'];
  const labelId = named ? `${btnId}-label` : undefined;
  // The button's own On or Off word is part of its name, so what a sighted person reads is what a screen reader says.
  const nameIds = labelId ? (words ? `${labelId} ${btnId}` : labelId) : undefined;
  const descId = rowed && description && !rest['aria-describedby'] ? `${btnId}-desc` : undefined;
  const name = labelId ? undefined : (typeof label === 'string' && !words ? label : rest['aria-label']);
  const btn = html`
    <button ...${rest} id=${btnId} type="button" role="switch" aria-checked=${on} aria-label=${name}
      aria-labelledby=${nameIds ?? rest['aria-labelledby']} aria-describedby=${descId ?? rest['aria-describedby']}
      class=${cx('mcsh-staff-switch__btn', on && 'is-on', !rowed && cls)} disabled=${disabled} onClick=${() => onChange?.(!on)}>
      <span class="mcsh-staff-switch__knob"></span>
      ${words && html`<span class="mcsh-staff-switch__text">${on ? onText : offText}</span>`}
    </button>
  `;
  if (!rowed) return btn;
  return html`
    <label class=${cx('mcsh-staff-switch', disabled && 'is-disabled', cls)} for=${btnId}>
      <span class="mcsh-staff-switch__copy">
        ${label && html`<strong id=${labelId}>${label}</strong>`}
        ${description && html`<span id=${descId} class="mcsh-quiet mcsh-sm">${description}</span>`}
      </span>
      ${btn}
    </label>
  `;
}

// --- rows that scroll sideways ------------------------------------------------------------

/**
 * A row that scrolls sideways, such as a tab strip or a segmented control on
 * a phone, fades out on the side that holds more, so the eighth tab is not
 * cut off at the edge. The element gets `data-fade` ("left", "right" or
 * "both") and the stylesheet draws the fade from it. Measured on mount, on
 * scroll, on resize and whenever its size changes.
 */
export function useScrollFade(ref, deps = []) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const more = el.scrollWidth - el.clientWidth;
      const left = more > 1 && el.scrollLeft > 1;
      const right = more > 1 && el.scrollLeft < more - 1;
      const want = left && right ? 'both' : left ? 'left' : right ? 'right' : null;
      if (want) {
        if (el.getAttribute('data-fade') !== want) el.setAttribute('data-fade', want);
      } else if (el.hasAttribute('data-fade')) el.removeAttribute('data-fade');
    };
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      ro?.disconnect();
    };
  }, deps);
}

/**
 * Scroll a strip sideways until `el` is in view. Only the strip moves:
 * `scrollIntoView` would also scroll the page to the strip, which on mount
 * jumps a page whose tabs sit below the fold.
 */
export function revealInStrip(strip, el, margin = 8) {
  if (!strip || !el || strip.scrollWidth <= strip.clientWidth) return;
  const s = strip.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  if (r.left < s.left) strip.scrollLeft += r.left - s.left - margin;
  else if (r.right > s.right) strip.scrollLeft += r.right - s.right + margin;
}

/**
 * Arrow keys on a `role="tablist"`: Left/Right move between its tabs and
 * wrap, Home/End jump to the ends, and the tab that gains focus is selected.
 * Pair it with a roving tabindex (`tablistIndex`) so Tab lands on the
 * selected tab once and the arrows do the rest.
 */
export function onTablistKeyDown(e) {
  const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
  if (!step && e.key !== 'Home' && e.key !== 'End') return;
  const tabs = Array.from(e.currentTarget.querySelectorAll('[role="tab"]')).filter((t) => !t.disabled);
  if (!tabs.length) return;
  const at = tabs.indexOf(document.activeElement);
  const next = e.key === 'Home' ? 0
    : e.key === 'End' ? tabs.length - 1
      : at === -1 ? 0 : (at + step + tabs.length) % tabs.length;
  e.preventDefault();
  tabs[next].focus();
  tabs[next].click();
}

/** `tabindex` for a tab: the selected one is reachable; the first stands in when none is. */
export function tablistIndex(selected, index, anySelected) {
  return selected || (!anySelected && index === 0) ? 0 : -1;
}

export { html };
