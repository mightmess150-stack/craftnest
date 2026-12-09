/**
 * The Databases tab's dialog: a tinted mark, the title, a close X, the body,
 * then the footer. Shared by the database list (create, rotate, connection,
 * delete) and the database browser (add a row, structure), so a dialog opened
 * from either looks like it came from the same product.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { OverlayClose, leavingClass, useOverlay } from './presence.js';
import { Portal } from './portal.js';

const html = htm.bind(h);

export function DbModal({ title, mark, markTone = 'orange', busy, wide = false, onClose, children, footer }) {
  const { leaving, close } = useOverlay(onClose, { busy });
  return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${close}>
    <div
      class=${leavingClass('mcsh-db-modal-scrim', leaving)}
      onClick=${(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div class=${`mcsh-db-modal${wide ? ' mcsh-db-modal--wide' : ''}`} role="dialog" aria-modal="true" aria-label=${title}>
        <div class="mcsh-db-modal-head">
          <div class="mcsh-db-modal-head-main">
            <span class=${`mcsh-db-modal-mark mcsh-db-modal-mark--${markTone}`}>
              <${Icon} name=${mark} size=${20} />
            </span>
            <h2 class="mcsh-db-modal-title">${title}</h2>
          </div>
          <button
            type="button"
            class="mcsh-db-modal-close"
            onClick=${close}
            disabled=${busy}
            aria-label=${title}
          >
            <${Icon} name="x" size=${20} />
          </button>
        </div>
        <div class="mcsh-db-modal-body">${children}</div>
        ${footer && html`<div class="mcsh-db-modal-foot">${footer}</div>`}
      </div>
    </div>
    <//>
    <//>
  `;
}
