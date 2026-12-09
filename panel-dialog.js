/**
 * Live-style panel dialog chrome: blur scrim, overlay-rung card, close X.
 *
 * The generic `Modal` is a title, a body and a footer. The dashboard dialogs
 * on the running site are custom portals with a mark, a red/orange border and
 * their own padding. This is that shell, shared so each dialog does not
 * reinvent the scrim.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { useT } from '../lib/i18n.js';
import { Icon } from '../lib/icons.js';
import { OverlayClose, leavingClass, useOverlay } from './presence.js';
import { Portal } from './portal.js';

const html = htm.bind(h);
const tc = useT('common');

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The dialogs that are open, innermost last: Escape closes only the top one. */
const open = [];

function focusables(card) {
  return [...card.querySelectorAll(FOCUSABLE)].filter((el) => el.getClientRects().length > 0 && !el.closest('[inert]'));
}

export function PanelDialog({
  title,
  mark,
  tone = 'default',
  size = 'md',
  busy = false,
  closeOnScrim = true,
  onClose,
  children,
  footer,
}) {
  const { leaving, close } = useOverlay(onClose, { busy });
  const card = useRef(null);
  const token = useRef({});

  // Focus goes into the dialog when it opens and back to what opened it when it
  // closes, and Tab stays inside while it is open.
  useEffect(() => {
    const opener = document.activeElement;
    const mine = token.current;
    open.push(mine);
    const el = card.current;
    if (el) {
      const first = focusables(el.querySelector('.mcsh-pd-body') || el)[0] || focusables(el)[0];
      (first || el).focus({ preventScroll: true });
    }
    return () => {
      const at = open.indexOf(mine);
      if (at >= 0) open.splice(at, 1);
      if (opener && opener !== document.body && opener.isConnected && typeof opener.focus === 'function') {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape' && open[open.length - 1] === token.current) close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  function trapTab(event) {
    if (event.key !== 'Tab' || !card.current) return;
    const items = focusables(card.current);
    if (!items.length) {
      event.preventDefault();
      card.current.focus({ preventScroll: true });
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const at = document.activeElement;
    if (event.shiftKey && (at === first || at === card.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && at === last) {
      event.preventDefault();
      first.focus();
    }
  }

  const cardClass = [
    'mcsh-pd',
    size === 'lg' ? 'mcsh-pd--lg' : '',
    tone === 'danger' ? 'mcsh-pd--danger' : '',
    tone === 'quote' ? 'mcsh-pd--quote' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${close}>
      <div
        class=${leavingClass('mcsh-pd-scrim', leaving)}
        onClick=${(event) => {
          if (closeOnScrim && event.target === event.currentTarget) close();
        }}
      >
        <div
          ref=${card}
          class=${cardClass}
          role="dialog"
          aria-modal="true"
          aria-label=${title}
          tabindex="-1"
          onKeyDown=${trapTab}
          onClick=${(event) => event.stopPropagation()}
        >
          <div class="mcsh-pd-head">
            <div class="mcsh-pd-head__title">
              ${mark}
              <h2 class=${mark ? 'mcsh-pd-title' : 'mcsh-pd-title mcsh-pd-title--sm'}>${title}</h2>
            </div>
            <button
              type="button"
              class="mcsh-pd-close"
              aria-label=${tc('actions.close')}
              disabled=${busy}
              onClick=${close}
            >
              <${Icon} name="x" size=${20} />
            </button>
          </div>
          <div class="mcsh-pd-body">${children}</div>
          ${footer && html`<div class="mcsh-pd-foot">${footer}</div>`}
        </div>
      </div>
    <//>
    <//>
  `;
}

export function CopyChip({ text, field, copiedField, onCopy }) {
  if (!text) return null;
  const done = copiedField === field;
  return html`
    <button
      type="button"
      class="mcsh-join-copy"
      title=${tc('actions.copy')}
      onClick=${() => onCopy(text, field)}
    >
      <${Icon} name=${done ? 'check' : 'copy'} size=${14} />
    </button>
  `;
}
