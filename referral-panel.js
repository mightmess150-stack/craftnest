/**
 * "Refer a friend" in the account (docs/architecture/MARKETING.md, "Referrals
 * and partners").
 *
 * The panel asks `GET portal/referrals` when it mounts and draws nothing until
 * the answer says the organization runs the program, so a storefront with the
 * program off shows no gap. It shows the customer's link with a Copy button,
 * what a referral earns (the credit goes to the wallet after the hold), the
 * counts, and the customer's referrals with a first name or "Someone", a
 * status in plain words and an amount. It sits last on its page, so its arrival
 * moves nothing above it.
 *
 * The file is the same in every storefront except the lines between the two
 * brand markers, which say where that storefront's words come from and which
 * surface and heading it draws; tests/test_marketing_storefront_ui.py holds
 * the rest equal. Its rules are the `ct-ref` part of the marketing region of
 * each storefront's stylesheet.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api } from '../api.js';
import { LINK_MAX, SHOWN, copyText, readReferrals, shortDate, walletMoney } from '../lib/referrals.js';
import { share } from '../lib/tag-items.js';

const html = htm.bind(h);

// <brand>
import { useT } from '../lib/i18n.js';

const CARD_CLASS = 'mcsh-ca-card';
const BUTTON_CLASS = 'mcsh-btn mcsh-btn-ghost mcsh-btn--sm';
const INPUT_CLASS = 'mcsh-input';
const HEADING = 'h3';

/** A button in this storefront's kit. */
function Btn({ class: className = '', children, ...rest }) {
  return html`<button type="button" class=${`${BUTTON_CLASS} ${className}`.trim()} ...${rest}>${children}</button>`;
}

/** `say(key, values)`: the storefront's own words for `group`, the English below when it has none. */
function useCopy(group, english) {
  const t = useT('common');
  return (key, values = {}) => t(`marketing.${group}.${key}`, { defaultValue: english[key], ...values });
}
// </brand>

const ENGLISH = {
  title: 'Refer a friend',
  lede: 'Share your link. When a friend pays a first invoice of {{threshold}} or more, you get {{reward}} in wallet credit. We add it after a {{days}} day hold.',
  welcome: 'Your friend gets {{welcome}} in wallet credit too.',
  linkLabel: 'Your referral link',
  copy: 'Copy link',
  copied: 'Link copied.',
  copyFailed: 'Could not copy. Select the link and copy it.',
  waiting: 'Waiting',
  credited: 'Credited',
  earned: 'Earned',
  listTitle: 'Your referrals',
  empty: 'No referrals yet. Share your link to get started.',
  statusWaiting: 'Waiting for the hold to end',
  statusCredited: 'Credited',
  statusVoid: 'Not credited',
  paysAt: 'Credit on {{date}}',
  paidAt: 'Credited {{date}}',
  showAll: 'Show all {{count}}',
  showFewer: 'Show fewer',
};

const STATUS_WORD = { waiting: 'statusWaiting', credited: 'statusCredited', void: 'statusVoid' };

/** What the last read said, so a return to the page draws at once and then checks again. */
let remembered = null;

function Referrals({ program }) {
  const say = useCopy('referrals', ENGLISH);
  const [copied, setCopied] = useState('');
  const [all, setAll] = useState(false);
  const field = useRef(null);
  const timer = useRef(0);

  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    const done = await copyText(program.link);
    if (done) share({ method: 'copy_link', contentType: 'referral_link' });
    if (!done && field.current) field.current.select();
    setCopied(done ? 'copied' : 'copyFailed');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(''), 4000);
  };

  const money = (amount, currency) => walletMoney(amount, currency || program.currency);
  const rows = all ? program.referrals : program.referrals.slice(0, SHOWN);
  const hidden = program.referrals.length - SHOWN;
  const welcomes = Number(program.welcome) > 0;

  return html`
    <section class=${`${CARD_CLASS} ct-ref`} aria-labelledby="ct-ref-title">
      <${HEADING} class="ct-ref__title" id="ct-ref-title">${say('title')}<//>
      <p class="ct-ref__lede">
        ${say('lede', { threshold: money(program.threshold), reward: money(program.reward), days: program.holdDays })}
        ${welcomes ? ` ${say('welcome', { welcome: money(program.welcome) })}` : ''}
      </p>
      <div class="ct-ref__link">
        <label class="ct-ref__sr" for="ct-ref-url">${say('linkLabel')}</label>
        <input
          id="ct-ref-url"
          ref=${field}
          class=${`${INPUT_CLASS} ct-ref__url`}
          type="text"
          readonly
          maxlength=${LINK_MAX}
          value=${program.link}
          autocomplete="off"
          spellcheck="false"
          onFocus=${(e) => e.currentTarget.select()}
        />
        <${Btn} class="ct-ref__copy" onClick=${copy}>${say('copy')}<//>
      </div>
      <p class=${`ct-ref__copied${copied === 'copyFailed' ? ' is-bad' : ''}`} role="status">${copied ? say(copied) : ''}</p>
      <dl class="ct-ref__stats">
        <div><dt>${say('waiting')}</dt><dd>${program.waiting}</dd></div>
        <div><dt>${say('credited')}</dt><dd>${program.credited}</dd></div>
        <div><dt>${say('earned')}</dt><dd>${money(program.earned)}</dd></div>
      </dl>
      <p class="ct-ref__list-title">${say('listTitle')}</p>
      ${program.referrals.length === 0
        ? html`<p class="ct-ref__empty">${say('empty')}</p>`
        : html`
          <ul class="ct-ref__list">
            ${rows.map((row) => html`
              <li class="ct-ref__row" key=${row.id}>
                <span class="ct-ref__who">${row.name}</span>
                <span class=${`ct-ref__state is-${row.status}`}>${say(STATUS_WORD[row.status])}</span>
                <span class="ct-ref__amount">${row.status === 'void' ? '\u2014' : money(row.amount, row.currency)}</span>
                ${row.status === 'credited' && row.paidAt ? html`<span class="ct-ref__when">${say('paidAt', { date: shortDate(row.paidAt) })}</span>` : null}
                ${row.status === 'waiting' && row.paysAt ? html`<span class="ct-ref__when">${say('paysAt', { date: shortDate(row.paysAt) })}</span>` : null}
              </li>
            `)}
          </ul>
          ${hidden > 0 && html`
            <${Btn} class="ct-ref__more" aria-expanded=${all ? 'true' : 'false'} onClick=${() => setAll(!all)}>
              ${all ? say('showFewer') : say('showAll', { count: program.referrals.length })}
            <//>
          `}
        `}
    </section>
  `;
}

/** Nothing until the API says the program is on, then the panel. */
export function ReferralPanel() {
  const [program, setProgram] = useState(remembered);

  useEffect(() => {
    let alive = true;
    readReferrals(api).then((out) => {
      remembered = out.program;
      if (alive) setProgram(out.program);
    });
    return () => {
      alive = false;
    };
  }, []);

  return program ? html`<${Referrals} program=${program} />` : null;
}
