/**
 * Brand marks for the invoice method tiles.
 *
 * Stroke icons do not read as Visa / PayPal / Bitcoin. These are the small
 * coloured badges customers already look for on a checkout. Card networks
 * rotate so one tile can show Visa, Mastercard, Discover and Amex.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';

const html = htm.bind(h);

function CardFace({ fill, children }) {
  return html`
    <svg viewBox="0 0 40 26" width="30" height="20" aria-hidden="true">
      <rect width="40" height="26" rx="3.5" fill=${fill} />
      ${children}
    </svg>
  `;
}

export function VisaMark() {
  return html`
    <${CardFace} fill="#1A1F71">
      <text
        x="20"
        y="17.2"
        text-anchor="middle"
        fill="#fff"
        font-size="9.5"
        font-weight="800"
        font-style="italic"
        font-family="Arial, Helvetica, sans-serif"
        letter-spacing="0.8"
      >VISA</text>
    <//>
  `;
}

export function MastercardMark() {
  return html`
    <${CardFace} fill="#1b1b1b">
      <circle cx="16" cy="13" r="7" fill="#EB001B" />
      <circle cx="24" cy="13" r="7" fill="#F79E1B" />
      <path d="M20 7.55a7 7 0 0 1 0 10.9 7 7 0 0 1 0-10.9z" fill="#FF5F00" />
    <//>
  `;
}

export function DiscoverMark() {
  return html`
    <${CardFace} fill="#fff">
      <text
        x="16.5"
        y="16.4"
        text-anchor="middle"
        fill="#111"
        font-size="6.2"
        font-weight="800"
        font-family="Arial, Helvetica, sans-serif"
        letter-spacing="0.2"
      >DISCOVER</text>
      <circle cx="33" cy="19" r="5.2" fill="#F76F1C" />
    <//>
  `;
}

export function AmexMark() {
  return html`
    <${CardFace} fill="#2E77BC">
      <text
        x="20"
        y="16.8"
        text-anchor="middle"
        fill="#fff"
        font-size="8"
        font-weight="800"
        font-family="Arial, Helvetica, sans-serif"
        letter-spacing="0.6"
      >AMEX</text>
    <//>
  `;
}

export function PaypalMark() {
  return html`
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path
        fill="#003087"
        d="M18.52 6.64c-.2-1.14-.8-2.06-1.74-2.68C15.8 3.3 14.4 3 12.62 3H7.36c-.5 0-.93.36-1.01.86L4.02 18.6c-.06.38.23.73.62.73h3.6l.9-5.73v.14c.08-.5.51-.86 1.01-.86h2.1c3.74 0 6.66-1.52 7.52-5.9.3-1.56.16-2.86-.25-3.34z"
      />
      <path
        fill="#009cde"
        d="M19.42 8.2c-.84 4.4-3.96 5.9-7.52 5.9H9.8L8.55 21.2c-.06.36.22.68.58.68h3.16c.44 0 .81-.32.88-.75l.03-.18.72-4.56.05-.26c.07-.43.44-.75.88-.75h.55c3.58 0 6.38-1.45 7.2-5.65.34-1.76.15-3.23-.58-4.3-.4.92-1.16 1.7-2.6 2.77z"
      />
      <path
        fill="#012169"
        d="M18.52 6.64c-.08.5-.24.98-.47 1.43-.84 3.27-3.34 4.96-6.63 4.96H9.16l.62-3.94h2.16c1.72 0 3.24-.28 4.22-1.1.8-.66 1.24-1.66 1.36-3.02.08-.54.06-1.02 0-1.33.2.2.38.44.52.74.28.62.42 1.38.48 2.26z"
      />
    </svg>
  `;
}

export function BitcoinMark() {
  return html`
    <svg viewBox="0 0 32 32" width="22" height="22" aria-hidden="true">
      <circle cx="16" cy="16" r="16" fill="#F7931A" />
      <path
        fill="#fff"
        d="M22.5 14.08c.3-2.02-1.24-3.1-3.34-3.83l.68-2.74-1.67-.41-.66 2.66c-.44-.11-.89-.21-1.33-.31l.67-2.68-1.66-.42-.69 2.74c-.36-.08-.72-.16-1.06-.25l.01-.01-2.3-.57-.44 1.78s1.24.28 1.21.3c.67.17.8.61.78.97l-.78 3.12c.05.01.11.03.17.05l-.18-.04-1.09 4.37c-.08.2-.29.51-.6.4.01.02-1.21-.3-1.21-.3l-.83 1.9 2.17.54c.4.1.8.21 1.19.3l-.69 2.77 1.66.42.68-2.74c.46.12.9.24 1.33.35l-.68 2.72 1.67.42.69-2.76c2.84.54 4.98.32 5.88-2.25.72-2.07-.04-3.26-1.53-4.04 1.09-.25 1.91-.97 2.13-2.45zm-3.8 5.34c-.52 2.07-4 0.95-5.13.67l.91-3.67c1.13.28 4.75.84 4.22 3zm.52-5.37c-.47 1.88-3.37.92-4.31.69l.83-3.32c.94.23 3.97.67 3.48 2.63z"
      />
    </svg>
  `;
}

const CARD_MARKS = [VisaMark, MastercardMark, DiscoverMark, AmexMark];

export function CardNetworkMark() {
  const [index, setIndex] = useState(0);

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (media.matches) return undefined;
    const id = setInterval(() => setIndex((n) => (n + 1) % CARD_MARKS.length), 1600);
    return () => clearInterval(id);
  }, []);

  return html`
    <span class="mcsh-paymark mcsh-paymark--card" aria-hidden="true">
      ${CARD_MARKS.map((Mark, i) => html`
        <span key=${i} class=${i === index ? 'is-on' : ''}>
          <${Mark} />
        </span>
      `)}
    </span>
  `;
}

export function MethodMark({ id }) {
  if (id === 'card') return html`<${CardNetworkMark} />`;
  if (id === 'paypal') {
    return html`<span class="mcsh-paymark mcsh-paymark--logo" aria-hidden="true"><${PaypalMark} /></span>`;
  }
  if (id === 'crypto') {
    return html`<span class="mcsh-paymark mcsh-paymark--logo" aria-hidden="true"><${BitcoinMark} /></span>`;
  }
  if (id === 'balance') {
    return html`
      <img
        class="mcsh-paymark mcsh-paymark--brand"
        src="/assets/images/logo-128.webp"
        alt=""
        width="22"
        height="22"
      />
    `;
  }
  if (id === 'paynow') return html`<${Icon} name="grid" size=${16} />`;
  return html`<${Icon} name="coins" size=${16} />`;
}

function TextMark({ fill, color = '#fff', label, size = 7.5 }) {
  return html`
    <${CardFace} fill=${fill}>
      <text
        x="20"
        y="16.2"
        text-anchor="middle"
        fill=${color}
        font-size=${size}
        font-weight="800"
        font-family="Arial, Helvetica, sans-serif"
        letter-spacing="0.4"
      >${label}</text>
    <//>
  `;
}

const CARD_BRAND_MARKS = {
  visa: VisaMark,
  mastercard: MastercardMark,
  discover: DiscoverMark,
  amex: AmexMark,
  'american express': AmexMark,
};

/** The bank debits and wallets a saved method can be, by Stripe's `method_type`, each with its own small badge. */
const SAVED_TYPE_MARKS = {
  sepa_debit: { fill: '#10298E', label: 'SEPA' },
  us_bank_account: { fill: '#0B6B3A', label: 'ACH' },
  bacs_debit: { fill: '#1D3C6E', label: 'BACS' },
  au_becs_debit: { fill: '#1D3C6E', label: 'BECS' },
  acss_debit: { fill: '#1D3C6E', label: 'PAD' },
  link: { fill: '#00D66F', color: '#0A2540', label: 'Link', size: 9 },
  cashapp: { fill: '#00D632', color: '#fff', label: '$', size: 12 },
  amazon_pay: { fill: '#232F3E', label: 'Amazon', size: 6.2 },
  revolut_pay: { fill: '#0A0A0A', label: 'Revolut', size: 6.2 },
  ideal: { fill: '#CC0066', label: 'iDEAL', size: 7 },
  bancontact: { fill: '#005498', label: 'Bancontact', size: 5.4 },
};

/** The words for a saved method: the API's `display_label`, which says what kind of method it is, and for an older card row the brand and last digits. A last four reads as a card only for a card. */
export function savedMethodLabel(method, fallback = '') {
  if (!method) return fallback;
  if (method.display_label) return String(method.display_label);
  const type = method.method_type || 'card';
  if (type === 'card' && (method.brand || method.last4)) {
    return [method.brand, method.last4 && `•••• ${method.last4}`].filter(Boolean).join(' ');
  }
  return fallback;
}

/** A small mark for a saved method chosen by its `method_type`: the card's own network, a badge for a bank or wallet, and a plain coin for a type nothing here knows. */
export function SavedMethodMark({ method }) {
  const type = (method && method.method_type) || 'card';
  if (type === 'card') {
    const Brand = CARD_BRAND_MARKS[String((method && method.brand) || '').toLowerCase()];
    return html`<span class="mcsh-paymark mcsh-paymark--saved" aria-hidden="true">${Brand ? html`<${Brand} />` : html`<${Icon} name="credit-card" size=${18} />`}</span>`;
  }
  if (type === 'paypal') {
    return html`<span class="mcsh-paymark mcsh-paymark--logo" aria-hidden="true"><${PaypalMark} /></span>`;
  }
  const known = SAVED_TYPE_MARKS[type];
  if (known) {
    return html`<span class="mcsh-paymark mcsh-paymark--saved" aria-hidden="true"><${TextMark} ...${known} /></span>`;
  }
  return html`<span class="mcsh-paymark mcsh-paymark--saved" aria-hidden="true"><${Icon} name="coins" size=${18} /></span>`;
}
