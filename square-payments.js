/**
 * The card form for a quote the API answers with a `square` adapter, loaded on demand.
 *
 * There is no intent to confirm. The SDK draws a card form in a container,
 * `tokenize()` turns what the customer typed into a single-use token, and the
 * page posts that token to our API, which charges it and answers in the same
 * request. The script is added the first time a card form opens and never
 * while a page loads; a second open reuses it. The application and location
 * ids come from the quote's `public` block, never from this file.
 *
 * A failed load clears itself, so the next call tries again. A script that
 * neither loads nor fails is given up on after `LOAD_TIMEOUT_MS`. The card is
 * not taken down when the page is hidden: the SDK's frames do not stop the
 * back/forward cache, and a card destroyed on `pagehide` came back blank when
 * the visitor pressed Back.
 *
 * The messages are built from the SDK's field names and never from its own
 * text, and they come from the storefront's locale files.
 */
import { useT } from './i18n.js';
import { firstName, lastName } from './profile.js';

const tp = useT('payment');

const SQUARE_SRC = 'https://web.squarecdn.com/v1/square.js';
const SQUARE_SANDBOX_SRC = 'https://sandbox.web.squarecdn.com/v1/square.js';

const LOAD_TIMEOUT_MS = 20000;

const scripts = new Map();

const DRAW_TIMEOUT_MS = 20000;

/** A form the SDK never finishes drawing (its frame blocked, a slow network) must not leave the dialog waiting for ever. */
function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

/** `destroy()` answers a promise that rejects when the card is already gone. */
function discard(card) {
  try {
    const gone = card?.destroy();
    if (gone && typeof gone.catch === 'function') gone.catch(() => {});
  } catch { /* already gone */ }
}

/** Add the SDK once and resolve when `window.Square` is ready. Rejects with a plain error, and a later call tries again. */
export function loadSquare({ sandbox = false } = {}) {
  const src = sandbox ? SQUARE_SANDBOX_SRC : SQUARE_SRC;
  if (window.Square && !scripts.has(src)) return Promise.resolve(window.Square);
  if (scripts.has(src)) return scripts.get(src);
  const promise = new Promise((resolve, reject) => {
    let timer = 0;
    const fail = () => {
      clearTimeout(timer);
      scripts.delete(src);
      document.querySelector(`script[src="${src}"]`)?.remove();
      reject(new Error(tp('square.loadFailed')));
    };
    const ready = () => {
      clearTimeout(timer);
      if (window.Square) resolve(window.Square);
      else fail();
    };
    timer = setTimeout(fail, LOAD_TIMEOUT_MS);
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      existing.addEventListener('load', ready, { once: true });
      existing.addEventListener('error', fail, { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = ready;
    script.onerror = fail;
    document.head.appendChild(script);
  });
  scripts.set(src, promise);
  return promise;
}

const FIELD_KEYS = new Set(['cardNumber', 'expirationDate', 'cvv', 'postalCode']);

/** A plain sentence for a failed `tokenize()`, built from the SDK's field names. */
function tokenizeMessage(result) {
  const errors = Array.isArray(result?.errors) ? result.errors : [];
  const field = errors.map((e) => e?.field).find((f) => FIELD_KEYS.has(f));
  return tp(field ? `square.${field}` : 'square.readFailed');
}

/** Digits after the point for a currency, so `2500` USD reads `25.00` to the SDK. */
function minorDigits(currency) {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  } catch {
    return 2;
  }
}

/** A quote's `charge_amount`, in minor units, as the major-unit string the SDK takes. */
export function majorUnits(minor, currency = 'USD') {
  const digits = minorDigits(String(currency).toUpperCase());
  const value = Number(minor) / 10 ** digits;
  return Number.isFinite(value) ? value.toFixed(digits) : String(minor);
}

/**
 * The signed-in customer as the card form takes them (`billing`, camel case, for
 * `tokenize`) and as `square-pay` and the setup confirm take them (`email`,
 * `contact`, snake case). Every field is optional: they only help the card check.
 */
export function buyerContact(me) {
  const billing = {};
  const contact = {};
  const given = firstName(me);
  const family = lastName(me);
  if (given) { billing.givenName = given; contact.given_name = given; }
  if (family) { billing.familyName = family; contact.family_name = family; }
  if (me && me.email) { billing.email = me.email; contact.email = me.email; }
  return { email: (me && me.email) || undefined, billing, contact };
}

/** The fresh quote a `square-pay` 412 `amount_changed` carries, or null for any other failure. */
export function amountChangedQuote(err) {
  const detail = err && err.status === 412 ? err.detail : null;
  if (!detail || typeof detail !== 'object' || detail.code !== 'amount_changed') return null;
  return detail.quote && typeof detail.quote === 'object' ? detail.quote : null;
}

const rgbaOf = (text) => {
  const found = String(text).match(/rgba?\(([^)]+)\)/i);
  if (!found) return null;
  const [r, g, b, a] = found[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  return [r, g, b, Number.isFinite(a) ? a : 1];
};

const hex = (channels) => `#${channels.map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, '0')).join('')}`;

/**
 * Square's `card({ style })` for the storefront's own colours. The SDK draws
 * in a frame that cannot read our custom properties, so each one is resolved
 * here to a solid hex colour, composited over the input's own surface when it
 * has transparency. Returns `undefined` when the page has none of the tokens,
 * and the SDK then draws its own look.
 */
export function cardStyle(container) {
  if (!container || typeof getComputedStyle !== 'function') return undefined;
  try {
    // A fresh element per token: the page may transition `color`, and an
    // element that changes colour would answer with the one it had before.
    const read = (token) => {
      const probe = document.createElement('span');
      probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;width:0;height:0';
      probe.style.setProperty('transition', 'none', 'important');
      probe.style.color = `var(${token})`;
      container.appendChild(probe);
      const color = rgbaOf(getComputedStyle(probe).color);
      probe.remove();
      return color;
    };
    const surface = read('--mcsh-surface-input');
    const text = read('--mcsh-text');
    if (!surface || !text) return undefined;
    const solid = (token, under = surface) => {
      const c = read(token);
      if (!c) return hex(text.slice(0, 3));
      const alpha = c[3];
      return hex([0, 1, 2].map((i) => c[i] * alpha + under[i] * (1 - alpha)));
    };
    const radius = getComputedStyle(container).getPropertyValue('--mcsh-r-md').trim() || '8px';
    const radiusPx = /rem$/.test(radius) ? `${parseFloat(radius) * 16}px` : radius;
    const quiet = solid('--mcsh-text-quiet');
    const danger = solid('--mcsh-danger');
    return {
      '.input-container': { borderColor: solid('--mcsh-line-control'), borderRadius: radiusPx },
      '.input-container.is-focus': { borderColor: solid('--mcsh-accent') },
      '.input-container.is-error': { borderColor: danger },
      '.message-text': { color: quiet },
      '.message-icon': { color: quiet },
      '.message-text.is-error': { color: danger },
      '.message-icon.is-error': { color: danger },
      input: { backgroundColor: hex(surface.slice(0, 3)), color: hex(text.slice(0, 3)), fontSize: '16px' },
      'input.is-error': { color: danger },
      'input::placeholder': { color: quiet },
    };
  } catch {
    return undefined;
  }
}

/**
 * Draw the card form in `container` and return the handle that pays with it.
 * `tokenize({ amount, currency, billing, intent })` takes `amount` in major
 * units (`25` or `'25.00'`) and answers `{ token, verificationToken? }`.
 * `intent` is `CHARGE` (the default), `CHARGE_AND_STORE` or `STORE`, which
 * takes no amount. It throws an `Error` with a plain message when the card is
 * not accepted. `onSubmit` runs when the customer presses Enter in a card
 * field and `onEscape` when they press Escape there. Both fire inside the
 * SDK's frame, where the page's own key handlers never see the key. `focus()`
 * puts the cursor in the card number.
 */
export async function createSquareCard({ applicationId, locationId, container, sandbox = false, style, onSubmit, onEscape }) {
  if (!container) throw new Error(tp('square.notSetUp'));
  if (!applicationId || !locationId) throw new Error(tp('square.notSetUp'));
  const Square = await loadSquare({ sandbox });
  let card = null;
  let destroyed = false;
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    discard(card);
    card = null;
  };
  const unusable = { tokenize: async () => { throw new Error(tp('square.readFailed')); }, destroy };
  try {
    await withTimeout((async () => {
      const payments = Square.payments(applicationId, locationId);
      const look = style === undefined ? cardStyle(container) : style;
      let created;
      try {
        created = await payments.card(look ? { style: look } : undefined);
      } catch (err) {
        if (!look) throw err;
        created = await payments.card();
      }
      if (destroyed) {
        discard(created);
        return;
      }
      card = created;
      if (onSubmit) card.addEventListener('submit', () => onSubmit());
      if (onEscape) card.addEventListener('escape', () => onEscape());
      await card.attach(container);
    })(), DRAW_TIMEOUT_MS);
  } catch {
    destroy();
    throw new Error(tp('square.connection'));
  }
  if (destroyed) return unusable;
  return {
    focus() {
      try { card?.focus('cardNumber'); } catch { /* the frame is not ready */ }
    },
    async tokenize({ amount, currency = 'USD', billing, intent = 'CHARGE' } = {}) {
      if (destroyed || !card) throw new Error(tp('square.readFailed'));
      const details = {
        intent,
        billingContact: billing || {},
        customerInitiated: true,
        sellerKeyedIn: false,
      };
      if (intent !== 'STORE') {
        details.amount = Number.isFinite(Number(amount)) ? Number(amount).toFixed(2) : String(amount);
        details.currencyCode = String(currency).toUpperCase();
      }
      let result;
      try {
        result = await card.tokenize(details);
      } catch {
        throw new Error(tp('square.readFailed'));
      }
      if (!result || result.status !== 'OK' || !result.token) throw new Error(tokenizeMessage(result));
      return result.verificationToken ? { token: result.token, verificationToken: result.verificationToken } : { token: result.token };
    },
    destroy,
  };
}
