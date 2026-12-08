/**
 * Cross-tab and refresh helpers for the support desk.
 *
 * Each tab used to keep its own ticket list and its own half-written reply.
 * A login in another tab already reloads the page; this covers the rest:
 * a ticket opened next door, a reply sent in a second window, and a draft
 * that must survive a reboot of the tab.
 */

const CHANNEL_NAME = 'mcsh-support';
const DRAFT_PREFIX = 'mcsh-support-draft:';

export function newClientRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `r-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function openSupportSync({ onEvent } = {}) {
  let channel = null;
  try {
    channel = new BroadcastChannel(CHANNEL_NAME);
  } catch {
    return { post() {}, close() {} };
  }
  const handler = (ev) => {
    if (ev?.data && typeof ev.data === 'object') onEvent?.(ev.data);
  };
  channel.addEventListener('message', handler);
  return {
    post(event) {
      try {
        channel.postMessage(event);
      } catch {
        /* private mode / closed channel */
      }
    },
    close() {
      try {
        channel.removeEventListener('message', handler);
        channel.close();
      } catch {
        /* ignore */
      }
    },
  };
}

export function draftKey(kind, id = '') {
  return `${DRAFT_PREFIX}${kind}${id ? `:${id}` : ''}`;
}

export function loadDraft(key) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function saveDraft(key, data) {
  try {
    if (!data || (!data.body && !data.subject && !data.department)) {
      sessionStorage.removeItem(key);
      return;
    }
    sessionStorage.setItem(key, JSON.stringify({ ...data, savedAt: Date.now() }));
  } catch {
    /* quota / private mode */
  }
}

export function clearDraft(key) {
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/** Logout must not leave the next account a half-written ticket. */
export function clearAllDrafts() {
  try {
    const keys = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const key = sessionStorage.key(i);
      if (key && key.startsWith(DRAFT_PREFIX)) keys.push(key);
    }
    keys.forEach((key) => sessionStorage.removeItem(key));
  } catch {
    /* ignore */
  }
}
