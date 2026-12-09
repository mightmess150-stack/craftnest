/**
 * Sticky transfer activity panel for the MCServerHost file manager.
 */
import { h } from '../vendor/preact.mjs';
import { createPortal } from '../vendor/compat.mjs';
import htm from '../vendor/htm.mjs';
import { useT } from '../lib/i18n.js';

const html = htm.bind(h);
const tc = useT('common');

const KIND_LABEL = {
  upload: 'Upload',
  download: 'Download',
  compress: 'Archive',
  extract: 'Extract',
  pull: 'Pull',
  delete: 'Delete',
  copy: 'Copy',
  rename: 'Rename',
  move: 'Move',
  chmod: 'Permissions',
  action: 'Working',
};

function statusText(item) {
  if (item.status === 'done') return 'Done';
  if (item.status === 'cancelled') return 'Cancelled';
  if (item.status === 'error') return item.error || 'Failed';
  if (item.pct != null) return `${item.pct}%`;
  return 'Working…';
}

export function FileTransferDock({ transfers = [], onCancel, onDismiss }) {
  if (!transfers.length) return null;
  const active = transfers.filter((t) => t.status === 'active').length;

  const dock = html`
    <div class="mcsh-fm-xfer-dock" role="status" aria-live="polite">
      <div class="mcsh-fm-xfer-head">
        <span class="mcsh-fm-xfer-title">${tc('labels.transfers')}</span>
        <span class="mcsh-fm-xfer-count">${tc('labels.activeCount', { count: active })}</span>
      </div>
      <ul class="mcsh-fm-xfer-list">
        ${transfers.map((item) => {
          const determinate = item.pct != null && item.status === 'active';
          const kind = KIND_LABEL[item.kind] || item.kind;
          return html`
            <li key=${item.id} class=${`mcsh-fm-xfer-item is-${item.status}`}>
              <div class="mcsh-fm-xfer-meta">
                <span class="mcsh-fm-xfer-kind">${kind}</span>
                <span class="mcsh-fm-xfer-label" title=${item.label}>${item.label}</span>
                <span class="mcsh-fm-xfer-status">${statusText(item)}</span>
              </div>
              <div class=${`mcsh-fm-xfer-track ${determinate ? '' : 'is-indeterminate'}`}>
                <span style=${determinate ? `width:${item.pct}%` : undefined}></span>
              </div>
              <div class="mcsh-fm-xfer-actions">
                ${item.status === 'active' && item.cancellable !== false && html`
                  <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => onCancel?.(item.id)}>
                    Cancel
                  </button>
                `}
                ${item.status !== 'active' && html`
                  <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => onDismiss?.(item.id)}>
                    Dismiss
                  </button>
                `}
              </div>
            </li>
          `;
        })}
      </ul>
    </div>
  `;
  if (typeof document === 'undefined') return dock;
  return createPortal(dock, document.body);
}
