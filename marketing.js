/**
 * Pieces the marketing pages share: the billing toggle, the FAQ accordion and
 * the sister-brands section. All three appear on more than one page and are
 * identical wherever they appear.
 */
import { h, Fragment } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { formatNumber } from '../lib/format.js';
import { periodSavingsBadge } from '../lib/catalog.js';
import { PERIODS, usePriceStore } from '../lib/pricing.js';

const html = htm.bind(h);

/**
 * A heading sentence with its highlighted words wrapped in `<hl>...</hl>`
 * (`Minecraft Server <hl>Hosting Plans</hl>`). The words in between become a
 * styled span and the rest stay plain text, so each language keeps its own word
 * order. A missing or stray tag leaves the sentence readable, and nothing is
 * ever put in as markup.
 */
export function withHighlight(sentence, className = 'mcsh-accent') {
  const text = String(sentence ?? '');
  const pattern = /<hl>([\s\S]*?)<\/hl>/g;
  const plain = (chunk) => chunk.replace(/<\/?hl>/g, '');
  const parts = [];
  let last = 0;
  let match = pattern.exec(text);
  while (match) {
    if (match.index > last) parts.push(plain(text.slice(last, match.index)));
    parts.push(
      html`<span class=${className} translate=${/MCServerHost/.test(match[1]) ? 'no' : undefined}>${plain(match[1])}</span>`,
    );
    last = pattern.lastIndex;
    match = pattern.exec(text);
  }
  if (last < text.length) parts.push(plain(text.slice(last)));
  return parts;
}

export function PriceToggle({ products } = {}) {
  const { billingPeriod, setBillingPeriod } = usePriceStore();
  return html`
    <div class="mcsh-period">
      ${PERIODS.map(
        (period) => html`
          <button
            type="button"
            key=${period.value}
            class=${billingPeriod === period.value ? 'is-active' : ''}
            onClick=${() => setBillingPeriod(period.value)}
          >
            <span class="mcsh-period__label">${period.label}</span>
            ${(() => {
              const badge = periodSavingsBadge(products, period.value);
              return badge && html`<span class="mcsh-period__badge">${badge}</span>`;
            })()}
          </button>
        `,
      )}
    </div>
  `;
}

export { BillingSelect } from './billing-select.js';

/**
 * Index of "What payment methods do you accept?".
 *
 * The locale files hold the FAQ as a positional array with no ids, so this
 * has to be an index. It survives translation because all twelve of them are
 * the same seven questions in the same order. A guard test holds that,
 * because a locale that reordered or dropped one would open the wrong
 * question without any error.
 */
const PAYMENTS_QUESTION = 4;

/**
 * Questions in two columns, opening on the fifth.
 *
 * `items` (a list of `{ question, answer }`), `title` and `subtitle` let a page
 * show its own questions: the subtitle is left out unless it is given, and a
 * list keeps its fifth question (billing on /products, upgrading on
 * /create-free-server) where `PAYMENTS_QUESTION` points. `hideContact` drops
 * the "Still have questions?" block, which every page passes.
 */
export function FAQSection({ hideContact = false, items, title, subtitle }) {
  const t = useT('home');
  const own = Array.isArray(items);
  const [open, setOpen] = useState(PAYMENTS_QUESTION);
  const homeItems = own ? null : t('faq.items', { returnObjects: true });
  const list = own ? items : Array.isArray(homeItems) ? homeItems : [];
  const half = Math.ceil(list.length / 2);

  const column = (slice, offset) =>
    slice.map((item, i) => {
      const index = offset + i;
      const isOpen = open === index;
      return html`
        <div class=${`mcsh-faq__item${isOpen ? ' is-open' : ''}`} key=${item.question}>
          <button
            type="button"
            class="mcsh-faq__q"
            aria-expanded=${isOpen ? 'true' : 'false'}
            onClick=${() => setOpen(isOpen ? -1 : index)}
          >
            <span>${item.question}</span>
            <span class="mcsh-faq__mark"><${Icon} name=${isOpen ? 'minus' : 'plus'} size=${14} /></span>
          </button>
          <div class="mcsh-faq__answer">
            <div class="mcsh-faq__answer-inner">
              <p class="mcsh-faq__a">${item.answer}</p>
            </div>
          </div>
        </div>
      `;
    });

  return html`
    <section class="mcsh-section mcsh-section--faq">
      <div class="mcsh-wrap mcsh-wrap--xl">
        <div class="mcsh-section__head">
          <p class="mcsh-eyebrow">${t('faq.badge')}</p>
          <h2 class="mcsh-h2">${own ? title : t('faq.title')}</h2>
          ${own ? (subtitle ? html`<p>${subtitle}</p>` : null) : html`<p>${t('faq.subtitle')}</p>`}
        </div>
        <div class="mcsh-faq">
          <div class="mcsh-faq__col">${column(list.slice(0, half), 0)}</div>
          <div class="mcsh-faq__col">${column(list.slice(half), half)}</div>
        </div>
        ${!hideContact
          && html`
              <div class="mcsh-faq__contact">
                <p>${t('faq.stillHaveQuestions')}</p>
                <a class="mcsh-link" href="/contact">${t('faq.contactSupport')}</a>
              </div>
            `}
      </div>
    </section>
  `;
}

const BRANDS = [
  {
    key: 'minehost',
    name: 'Minehost',
    href: 'https://www.minehost.com',
    domain: 'minehost.com',
    mark: '/assets/images/minehost.png',
  },
  {
    key: 'coritan',
    name: 'Coritan',
    href: 'https://www.coritan.com',
    domain: 'coritan.com',
    wordmark: '/assets/images/coritan-206.webp',
    wordmarkSrcset: '/assets/images/coritan-206.webp 206w, /assets/images/coritan-309.webp 309w',
  },
];

export function OtherBrandsSection() {
  const t = useT('home');
  return html`
    <section class="mcsh-section mcsh-section--brands">
      <div class="mcsh-wrap mcsh-wrap--xl">
        <div class="mcsh-section__head">
          <p class="mcsh-eyebrow">${t('brands.badge')}</p>
          <h2 class="mcsh-h2">
            ${t('brands.title')} <span class="mcsh-accent">${t('brands.titleHighlight')}</span>
          </h2>
          <p>${t('brands.subtitle')}</p>
        </div>
        <div class="mcsh-brands">
          ${BRANDS.map(
            (brand) => html`
              <a
                class="mcsh-brand-card"
                key=${brand.key}
                href=${brand.href}
                target="_blank"
                rel="noopener noreferrer"
              >
                <div class="mcsh-brand-card__head">
                  ${brand.wordmark
                    ? html`<img class="mcsh-brand-card__wordmark" src=${brand.wordmark} srcset=${brand.wordmarkSrcset} sizes="103px" alt=${brand.name} width="103" height="28" />`
                    : html`
                        <${Fragment}>
                          <img class="mcsh-brand-card__mark" src=${brand.mark} alt="" width="32" height="32" />
                          <span class="mcsh-brand-card__name" translate="no">${brand.name}</span>
                        <//>
                      `}
                </div>
                <p class="mcsh-brand-card__tagline">${t(`brands.items.${brand.key}.tagline`)}</p>
                <p class="mcsh-brand-card__desc">${t(`brands.items.${brand.key}.description`)}</p>
                <span class="mcsh-brand-card__cta">
                  ${t('brands.visit', { domain: brand.domain })}
                  <${Icon} name="external-link" size=${14} />
                </span>
              </a>
            `,
          )}
        </div>
      </div>
    </section>
  `;
}

/** The last figure each named counter settled on, so a page drawn again starts from it. */
const SEEN_FIGURES = new Map();

/**
 * Live's hero clock: ease-out from the last figure to the new one in 500ms,
 * digits grouped in the page's language. First paint is 0 → the live total.
 *
 * A counter with a `memory` name starts from the figure it last showed under
 * that name: a visitor who comes back to the page, and the copy of the page the
 * router holds on screen while the next one loads, draw the figure they had
 * and do not count up from zero again.
 */
export function AnimatedCounter({ value, duration = 500, startDelay = 0, memory = '' }) {
  const target = Number(value || 0);
  const [shown, setShown] = useState(() => (memory && SEEN_FIGURES.get(memory)) || 0);
  if (memory && target && target === shown) SEEN_FIGURES.set(memory, target);
  const [ticking, setTicking] = useState(false);
  const rafRef = useRef(null);
  const delayRef = useRef(null);
  const startedAtRef = useRef(null);
  const fromRef = useRef(0);
  const begunRef = useRef(false);

  useEffect(() => {
    if (target === shown) return undefined;
    fromRef.current = shown;
    startedAtRef.current = null;
    const tick = (now) => {
      if (!startedAtRef.current) startedAtRef.current = now;
      const t = Math.min((now - startedAtRef.current) / duration, 1);
      const eased = t * (2 - t);
      setShown(Math.round(fromRef.current + (target - fromRef.current) * eased));
      if (t < 1) rafRef.current = requestAnimationFrame(tick);
      else {
        setTicking(false);
        setShown(target);
      }
    };
    const start = () => {
      setTicking(true);
      rafRef.current = requestAnimationFrame(tick);
    };
    if (begunRef.current) start();
    else {
      begunRef.current = true;
      delayRef.current = window.setTimeout(start, startDelay);
    }
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (delayRef.current) clearTimeout(delayRef.current);
    };
  }, [target]);

  return html`<span class=${`mcsh-counter${ticking ? ' is-ticking' : ''}`}>${formatNumber(shown)}</span>`;
}
