/**
 * The staff console's dialogs: `StaffModal`, `Drawer` and `useStaffConfirm`,
 * all on one dialog stack.
 *
 * `components/ui.js` keeps its `Modal` and `useConfirm` for the customer
 * panel; this module wears the same chrome (`.mcsh-modal-scrim`, `.mcsh-modal`)
 * and adds what a console that opens a dialog from a dialog needs:
 *
 *   - focus moves in and Tab cycles inside (`getClientRects` decides what is
 *     really tabbable, so a hidden field is skipped);
 *   - the page behind is `inert`: every sibling on the way up to `<body>`,
 *     skipping the dialogs stacked above this one and any open popover;
 *   - the body scroll lock is counted (`components/scroll-lock.js`), so a
 *     confirm closing over a drawer leaves the drawer's hold in place;
 *   - Escape closes the topmost dialog only, and not while a `Menu` or
 *     `HelpTip` is open; a `useConfirm` question from ui.js mounted over ours
 *     counts as topmost too;
 *   - a click closes only when the press *started* on the backdrop, so a drag
 *     that selects text and ends outside is not a dismissal;
 *   - `[autofocus]` / `[data-autofocus]` names the field that takes focus,
 *     otherwise the first control that is not the close button;
 *   - focus returns to whatever opened the dialog, waiting until a busy
 *     opener is enabled again, and even when the opener went `disabled`
 *     before the dialog mounted (focus had fallen to `<body>`, or on to an
 *     `autofocus` field in the dialog; the element focused before that is
 *     the opener).
 *
 * Pages import from `components/staff-ui.js`, which re-exports this module.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useId, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { Portal } from './portal.js';
import { DRAWER_MS, OverlayClose, leavingClass, useOverlay, usePresence } from './presence.js';
import { lockScroll, unlockScroll } from './scroll-lock.js';
import { Button, TextArea, TextInput, cx, iconNode } from './staff-controls.js';

const html = htm.bind(h);

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Rendered and laid out; a fixed-position child counts, `display: none` does not. */
const isTabbable = (el) => el.getClientRects().length > 0 || el === document.activeElement;

/** The dialogs that are open, bottom to top. */
const _dialogs = [];

/**
 * The last few elements that held focus, newest last. A dialog often mounts
 * after its opener was set `disabled` for the request that precedes it (a
 * row menu disabled while the credentials it asked for load, a bulk bar
 * disabled while its run dialog is open), and a disabled element drops
 * focus to `<body>`. With focus on `<body>`, the browser then hands it to a
 * field inside the dialog that carries `autofocus` before the dialog's own
 * effect runs. Either way the opener is the newest element outside the
 * dialog that held focus.
 */
const _focusHistory = [];
const FOCUS_HISTORY = 8;
if (typeof document !== 'undefined') {
  document.addEventListener('focusin', (e) => {
    _focusHistory.push(e.target);
    if (_focusHistory.length > FOCUS_HISTORY) _focusHistory.shift();
  }, true);
}
const isNobody = (el) => !el || el === document.body || el === document.documentElement;
function openerOf(root) {
  const active = document.activeElement;
  if (!isNobody(active) && !root.contains(active)) return active;
  for (let i = _focusHistory.length - 1; i >= 0; i--) {
    const el = _focusHistory[i];
    if (el && el.isConnected && !root.contains(el) && !isNobody(el)) return el;
  }
  return active;
}

/** How many staff dialogs are open; for tests and probes. */
export function dialogCount() {
  return _dialogs.length;
}

/**
 * A dialog from outside this module, such as a `useConfirm` question from
 * ui.js, sits above `root` when it mounted after it: portals append to
 * `<body>` in mount order, so "later in the document" is "on top".
 */
function foreignDialogAbove(root) {
  for (const el of document.querySelectorAll('[role="dialog"], [role="alertdialog"]')) {
    if (_dialogs.some((d) => d.root === el || d.root.contains(el))) continue;
    if (root.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) return true;
  }
  return false;
}

/**
 * A dialog owns the keyboard while it is open. The effect depends on `active`
 * alone: pages pass a fresh `onClose` arrow on every render, and re-running
 * this on each keystroke inside the dialog moved focus back to the first
 * field while someone typed in the second.
 *
 * `onClose` may be null for a dialog that must be answered (Escape then does
 * nothing); the trap, the inert page and the lock still apply.
 */
export function useDialogFocus(ref, active, onClose) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!active) return undefined;
    const root = ref.current;
    if (!root) return undefined;
    const entry = { root, touched: [] };
    _dialogs.push(entry);
    lockScroll();
    const opener = openerOf(root);
    if (!root.hasAttribute('tabindex')) root.setAttribute('tabindex', '-1');
    const focusables = () => Array.from(root.querySelectorAll(FOCUSABLE)).filter(isTabbable);
    // Marking the page inert waits a tick so that two dialogs mounting in one
    // render (a drawer and the confirm already open over it) have both
    // registered: the lower one must leave the upper one's tree alone.
    const settle = setTimeout(() => {
      if (!root.isConnected) return;
      const above = _dialogs.slice(_dialogs.indexOf(entry) + 1).map((d) => d.root);
      let node = root;
      while (node && node.parentElement && node !== document.body) {
        const parent = node.parentElement;
        for (const sib of Array.from(parent.children)) {
          if (sib === node || sib.inert || sib.tagName === 'SCRIPT' || sib.tagName === 'STYLE' || sib.tagName === 'LINK') continue;
          if (sib.hasAttribute('data-dialog-backdrop') || sib.hasAttribute('data-staff-popover')) continue;
          if (above.some((r) => sib === r || sib.contains(r))) continue;
          sib.inert = true;
          entry.touched.push(sib);
        }
        node = parent;
      }
      // The first *field*: not the X, and not a HelpTip's `?`. A label's help
      // button comes before its control in the DOM, and focusing it opens the tip.
      const wanted = root.querySelector('[autofocus], [data-autofocus]');
      const first = wanted || focusables().find((el) => !el.classList.contains('mcsh-staff-dialog__close') && !el.classList.contains('mcsh-staff-help__btn')) || focusables()[0] || root;
      first.focus({ preventScroll: true });
      if (first.tagName === 'INPUT' && typeof first.select === 'function' && first.value) first.select();
    }, 0);
    const onKey = (e) => {
      if (e.key !== 'Tab') return;
      const list = focusables();
      if (!list.length) { e.preventDefault(); root.focus(); return; }
      const idx = list.indexOf(document.activeElement);
      if (e.shiftKey && idx <= 0) { e.preventDefault(); list[list.length - 1].focus(); }
      else if (!e.shiftKey && (idx === -1 || idx === list.length - 1)) { e.preventDefault(); list[0].focus(); }
    };
    const onEscape = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (_dialogs[_dialogs.length - 1] !== entry) return;
      // A popover on top answers Escape first: a Menu or HelpTip (they mark
      // themselves), or a `Select` whose list is open (it listens on `window`,
      // after this handler, so `defaultPrevented` cannot tell us yet).
      if (document.querySelector('[data-staff-popover], .mcsh-pick.is-open')) return;
      if (foreignDialogAbove(root)) return;
      closeRef.current?.();
    };
    root.addEventListener('keydown', onKey);
    document.addEventListener('keydown', onEscape);
    return () => {
      clearTimeout(settle);
      root.removeEventListener('keydown', onKey);
      document.removeEventListener('keydown', onEscape);
      const at = _dialogs.indexOf(entry);
      if (at >= 0) _dialogs.splice(at, 1);
      for (const el of entry.touched) el.inert = false;
      unlockScroll();
      restoreFocus(opener);
    };
  }, [active, ref]);
}

/** How long a closed dialog waits for a busy opener to take focus back. */
const RESTORE_WAIT_MS = 15000;

/**
 * Focus goes back to whatever opened the dialog. A confirm's opener is often
 * `loading` by the time the dialog has left, because the button is disabled
 * while the request it confirmed runs. A disabled button cannot take focus,
 * so focus would fall to `<body>`. The opener is watched until it is enabled
 * again and takes focus then, unless something else has taken it meanwhile.
 */
function restoreFocus(opener) {
  if (!opener || typeof opener.focus !== 'function' || !document.contains(opener)) return;
  const idle = () => document.activeElement === document.body || document.activeElement == null || document.activeElement === document.documentElement;
  const busy = () => opener.disabled || opener.getAttribute('aria-disabled') === 'true' || opener.getAttribute('aria-busy') === 'true';
  opener.focus({ preventScroll: true });
  if (document.activeElement === opener || !busy() || typeof MutationObserver !== 'function') return;
  let timer = 0;
  const observer = new MutationObserver(() => {
    if (!document.contains(opener)) { observer.disconnect(); clearTimeout(timer); return; }
    if (busy()) return;
    observer.disconnect();
    clearTimeout(timer);
    if (idle()) opener.focus({ preventScroll: true });
  });
  observer.observe(opener, { attributes: true, attributeFilter: ['disabled', 'aria-disabled', 'aria-busy'] });
  timer = setTimeout(() => observer.disconnect(), RESTORE_WAIT_MS);
}

/**
 * The scrim's click-to-close: only when the press began on the scrim itself.
 * Returns the two handlers for the scrim element.
 */
function useBackdropClose(panelRef, close) {
  const pressedOutside = useRef(false);
  const onPointerDown = (e) => { pressedOutside.current = !panelRef.current?.contains(e.target); };
  const onClick = (e) => {
    const outside = pressedOutside.current && !panelRef.current?.contains(e.target);
    pressedOutside.current = false;
    if (outside) close?.();
  };
  return { onPointerDown, onClick };
}

const MODAL_SIZES = new Set(['sm', 'md', 'lg', 'xl', 'full']);

/**
 * A titled dialog: head, scrolling body, pinned footer. `size` sm · md · lg ·
 * xl · full; `tone="danger"` paints the mark and title; `icon` puts a mark
 * before the title; `busy` refuses to close (a request is in flight);
 * `dismissable={false}` removes the X and ignores Escape and the backdrop.
 * `leaving` is for a parent that runs its own presence (`useStaffConfirm`);
 * left alone, the dialog plays its own leave.
 */
export function StaffModal({
  title, subtitle, icon, children, footer, onClose, size = 'md', tone, busy = false, dismissable = true,
  role = 'dialog', leaving: leavingFromParent, closeLabel = 'Close', class: cls = '',
}) {
  const exit = useOverlay(onClose, { busy });
  const managed = leavingFromParent == null;
  const leaving = managed ? exit.leaving : leavingFromParent;
  const close = managed ? exit.close : onClose;
  const dismiss = dismissable && onClose ? close : null;
  const panelRef = useRef(null);
  const titleId = useId();
  useDialogFocus(panelRef, true, dismiss);
  const scrim = useBackdropClose(panelRef, dismiss);
  const sized = MODAL_SIZES.has(size) ? size : 'md';
  return html`
    <${Portal}>
      <${OverlayClose.Provider} value=${close}>
        <div class=${leavingClass('mcsh-modal-scrim mcsh-staff-scrim', leaving)} data-staff-dialog onPointerDown=${scrim.onPointerDown} onClick=${scrim.onClick}>
          <div ref=${panelRef} role=${role} aria-modal="true" aria-labelledby=${titleId} aria-busy=${busy ? 'true' : undefined}
            class=${cx('mcsh-modal', 'mcsh-staff-dialog', `mcsh-staff-dialog--${sized}`, tone && `mcsh-staff-dialog--${tone}`, cls)}>
            <div class="mcsh-modal__head mcsh-staff-dialog__head">
              ${icon && html`<span class="mcsh-staff-dialog__mark">${iconNode(icon, 18)}</span>`}
              <div class="mcsh-staff-dialog__copy">
                <h2 id=${titleId} class="mcsh-staff-dialog__title">${title}</h2>
                ${subtitle && html`<p class="mcsh-staff-dialog__sub">${subtitle}</p>`}
              </div>
              ${dismiss && html`
                <button type="button" class="mcsh-btn mcsh-btn-quiet mcsh-staff-dialog__close" aria-label=${closeLabel} onClick=${dismiss}>
                  <${Icon} name="x" size=${16} />
                </button>
              `}
            </div>
            <div class="mcsh-modal__body mcsh-staff-dialog__body">${children}</div>
            ${footer && html`<div class="mcsh-modal__foot mcsh-staff-dialog__foot">${footer}</div>`}
          </div>
        </div>
      <//>
    <//>
  `;
}

const DRAWER_SIZES = new Set(['sm', 'md', 'lg', 'xl']);

/**
 * A sheet from the right edge, for a record's detail without leaving the
 * list. Same stack as `StaffModal`: a confirm opened from inside it lands on
 * top and Escape answers the confirm first.
 */
export function Drawer({ title, subtitle, icon, children, footer, onClose, size = 'md', side = 'right', busy = false, closeLabel = 'Close', class: cls = '' }) {
  const { leaving, close } = useOverlay(onClose, { busy, durationMs: DRAWER_MS });
  const panelRef = useRef(null);
  const titleId = useId();
  useDialogFocus(panelRef, true, onClose ? close : null);
  const scrim = useBackdropClose(panelRef, onClose ? close : null);
  const sized = DRAWER_SIZES.has(size) ? size : 'md';
  return html`
    <${Portal}>
      <${OverlayClose.Provider} value=${close}>
        <div class=${leavingClass('mcsh-staff-drawer-scrim', leaving)} data-staff-dialog onPointerDown=${scrim.onPointerDown} onClick=${scrim.onClick}>
          <aside ref=${panelRef} role="dialog" aria-modal="true" aria-labelledby=${titleId} aria-busy=${busy ? 'true' : undefined}
            class=${cx('mcsh-staff-drawer', `mcsh-staff-drawer--${sized}`, side === 'left' && 'mcsh-staff-drawer--left', cls)}>
            <div class="mcsh-staff-drawer__head">
              ${icon && html`<span class="mcsh-staff-dialog__mark">${iconNode(icon, 18)}</span>`}
              <div class="mcsh-staff-dialog__copy">
                <h2 id=${titleId} class="mcsh-staff-dialog__title">${title}</h2>
                ${subtitle && html`<p class="mcsh-staff-dialog__sub">${subtitle}</p>`}
              </div>
              ${onClose && html`
                <button type="button" class="mcsh-btn mcsh-btn-quiet mcsh-staff-dialog__close" aria-label=${closeLabel} onClick=${close}>
                  <${Icon} name="x" size=${16} />
                </button>
              `}
            </div>
            <div class="mcsh-staff-drawer__body">${children}</div>
            ${footer && html`<div class="mcsh-staff-drawer__foot">${footer}</div>`}
          </aside>
        </div>
      <//>
    <//>
  `;
}

/** The longest reason a confirm takes unless it says otherwise; the API's limit for one. */
const REASON_MAX = 300;

/**
 * The question `useStaffConfirm` asks. `phrase` makes it a typed confirmation:
 * the answer button stays disabled until the phrase is typed back. `reason`
 * asks why in a required box, and the answer is the trimmed text.
 */
function ConfirmSheet({ title, body, icon, danger = false, confirmLabel, cancelLabel, phrase, reason, size = 'sm', leaving, onAnswer }) {
  const [typed, setTyped] = useState('');
  const [why, setWhy] = useState('');
  const reasonId = useId();
  const ask = reason ? (typeof reason === 'object' ? reason : {}) : null;
  const max = Number(ask?.max) > 0 ? Number(ask.max) : REASON_MAX;
  const ready = (!phrase || typed.trim() === String(phrase).trim()) && (!ask || why.trim().length > 0);
  const answer = () => onAnswer(ask ? why.trim() : true);
  const plain = !phrase && !ask;
  const mark = icon || (danger ? 'alert-triangle' : 'help-circle');
  const footer = html`
    <${Button} variant="ghost" onClick=${() => onAnswer(false)} data-autofocus=${danger && plain ? 'true' : undefined}>${cancelLabel || 'Cancel'}<//>
    <${Button} variant=${danger ? 'danger' : 'accent'} disabled=${!ready} onClick=${answer} data-autofocus=${!danger && plain ? 'true' : undefined}>${confirmLabel || 'Confirm'}<//>
  `;
  return html`
    <${StaffModal} title=${title} icon=${mark} tone=${danger ? 'danger' : undefined} size=${size} role="alertdialog" footer=${footer}
      leaving=${leaving} onClose=${() => onAnswer(false)} class="mcsh-staff-confirm">
      ${body && html`<div class="mcsh-staff-confirm__body">${body}</div>`}
      ${ask && html`
        <div class="mcsh-field mcsh-staff-confirm__phrase">
          <label class="mcsh-label" for=${reasonId}>
            ${ask.label || 'Reason'}
            <span class="mcsh-staff-field__req" aria-hidden="true">*</span>
          </label>
          <${TextArea} id=${reasonId} rows=${3} maxlength=${max} value=${why} onChange=${setWhy} placeholder=${ask.placeholder} autofocus
            aria-required="true" aria-describedby=${ask.hint ? `${reasonId}-note` : undefined} />
          ${ask.hint && html`<p id=${`${reasonId}-note`} class="mcsh-hint">${ask.hint}</p>`}
        </div>
      `}
      ${phrase && html`
        <label class="mcsh-field mcsh-staff-confirm__phrase">
          <span class="mcsh-label">Type <strong class="mcsh-mono">${phrase}</strong> to continue</span>
          <${TextInput} maxlength=${Math.max(255, String(phrase).length)} value=${typed} onChange=${setTyped} mono autofocus=${!ask} autocomplete="off" spellcheck="false" aria-label=${`Type ${phrase} to continue`}
            onKeyDown=${(e) => { if (e.key === 'Enter' && ready) { e.preventDefault(); answer(); } }} />
        </label>
      `}
    <//>
  `;
}

/**
 * Confirmation for anything that changes money, access or a running server.
 *
 * Returns a `confirm(...)` that resolves to a boolean, plus the element to
 * render. The same shape as ui.js's `useConfirm`, so a page moves over by
 * renaming the import; the difference is the dialog stack above, and
 * `phrase` for the irreversible ones.
 *
 * `confirm({ title, body, confirmLabel, cancelLabel, danger, icon, phrase, reason, size })`.
 *
 * `reason` (`true`, or `{ label, placeholder, hint, max }`) is for an action
 * the API refuses without one: a required box under the body takes the
 * focus, the answer button waits until it holds text, and the promise
 * resolves to that text, trimmed, instead of `true`. Cancel is still `false`.
 */
export function useStaffConfirm() {
  const [pending, setPending] = useState(null);
  const held = useRef(null);
  if (pending) held.current = pending;
  const { shown, leaving } = usePresence(Boolean(pending));
  const current = pending || (shown ? held.current : null);

  const confirm = useCallback(
    (options) => new Promise((resolve) => { setPending({ ...(options || {}), resolve }); }),
    [],
  );

  const close = (answer) => {
    if (pending) pending.resolve(answer);
    setPending(null);
  };

  const modal = current && shown
    ? html`
      <${ConfirmSheet}
        title=${current.title || 'Are you sure?'}
        body=${current.body}
        icon=${current.icon}
        danger=${Boolean(current.danger)}
        confirmLabel=${current.confirmLabel}
        cancelLabel=${current.cancelLabel}
        phrase=${current.phrase}
        reason=${current.reason}
        size=${current.size || 'sm'}
        leaving=${leaving}
        onAnswer=${close}
      />
    `
    : null;

  return { confirm, modal };
}

export { html };
