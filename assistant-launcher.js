/**
 * The assistant's button, on every storefront, panel and staff page.
 *
 * It asks once per tab whether the store has the assistant (after the page has
 * painted) and draws nothing until it knows. The chat panel and the whole
 * stylesheet load on the first press, as the wallet drawer does, so a page
 * pays for a button and nothing more. mcserverhost_frontend/DESIGN.md
 * (**Assistant**) is the contract.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { ensureStylesheet } from '../lib/stylesheets.js';
import { assistantConfig } from '../lib/assistant-api.js';

const html = htm.bind(h);
const tc = useT('common');
const ENABLED_KEY = 'mcsh-assistant-enabled';
/**
 * The button's place and shape are inline, so the rules of every public page's
 * own sheet stay as they were (tests/test_page_stylesheets.py holds the home
 * page's sheet to a budget); its colours are the accent button's.
 */
const FAB_STYLE = 'position:fixed;inset-block-end:1.25rem;inset-inline-end:1.25rem;z-index:190;width:3.25rem;height:3.25rem;'
  + 'padding:0;border-radius:9999px;box-shadow:0 8px 24px rgba(0,0,0,.45)';

const loadPanel = () => Promise.all([import('./assistant-panel.js'), ensureStylesheet('app')]).then(([m]) => m.AssistantPanel);

function cachedEnabled() {
  try {
    const value = sessionStorage.getItem(ENABLED_KEY);
    return value === null ? null : value === '1';
  } catch {
    return null;
  }
}

function whenIdle(fn) {
  if (typeof window.requestIdleCallback === 'function') return window.requestIdleCallback(fn, { timeout: 4000 });
  return setTimeout(fn, 1500);
}

export function AssistantLauncher() {
  const [enabled, setEnabled] = useState(cachedEnabled);
  const [Panel, setPanel] = useState(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (enabled !== null) return undefined;
    let live = true;
    whenIdle(() => {
      assistantConfig({ signedOut: true })
        .then((config) => {
          const on = Boolean(config && config.enabled);
          try { sessionStorage.setItem(ENABLED_KEY, on ? '1' : '0'); } catch { /* not kept */ }
          if (live) setEnabled(on);
        })
        .catch(() => {});
    });
    return () => { live = false; };
  }, []);

  if (!enabled) return null;

  const press = () => {
    if (Panel) {
      setOpen(true);
      return;
    }
    loadPanel().then((P) => { setPanel(() => P); setOpen(true); }).catch(() => {});
  };

  return html`
    ${!open && html`
      <button type="button" class="mcsh-btn mcsh-btn-accent" style=${FAB_STYLE} aria-label=${tc('assistant.open')} title=${tc('assistant.open')} onClick=${press}>
        <${Icon} name="message-circle" size=${24} />
      </button>
    `}
    ${Panel && html`<${Panel} open=${open} onClose=${() => setOpen(false)} />`}
  `;
}
