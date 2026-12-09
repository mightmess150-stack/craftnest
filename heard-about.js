/**
 * The "How did you first hear about us?" card on the page a buyer lands on
 * after an order (docs/architecture/MARKETING.md, "Attribution on customers
 * and orders").
 *
 * One tap on an option saves it. Other opens a field for a few words (200
 * characters at most) and a Save button. The first answer wins on the server,
 * and this browser shows the question once per invoice (`lib/heard-about.js`
 * keeps that memory). After an answer the card says thanks for four seconds
 * and goes. It is shown only to the browser that placed or paid the order, and
 * only while the API says the order has no answer yet.
 *
 * The card draws from the built in options as soon as it mounts, so nothing
 * moves when the API's own answer arrives. It leaves the page again when the
 * API says the order is answered or cannot be answered.
 *
 * The file is the same in every storefront except the lines between the two
 * brand markers, which say how that storefront draws a button and where its
 * words come from; tests/test_heard_about_ui.py holds the rest equal. Its
 * rules are the `ct-heard` region of each storefront's stylesheet.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api } from '../api.js';
import {
  OPTIONS,
  OTHER_MAX,
  THANKS_MS,
  answerFor,
  cleanOther,
  isOwnOrder,
  loadQuestion,
  markAsked,
  pendingFreeOrder,
  saveAnswer,
  wasAsked,
} from '../lib/heard-about.js';

const html = htm.bind(h);

// <brand>
import { useT } from '../lib/i18n.js';

const BUTTON_CLASS = { solid: 'mcsh-btn mcsh-btn-accent', plain: 'mcsh-btn mcsh-btn-ghost' };
const INPUT_CLASS = 'mcsh-input';

/** A button in this storefront's kit: `solid` for the save button and the picked option, `plain` for the rest. */
function Btn({ tone = 'plain', class: className = '', children, ...rest }) {
  return html`<button type="button" class=${`${BUTTON_CLASS[tone]} ${className}`.trim()} ...${rest}>${children}</button>`;
}

/** The words, from the storefront's own copy when it has any. `label` names an option. */
function useCopy(english) {
  const t = useT('common');
  const words = {};
  for (const key of Object.keys(english)) words[key] = t(`heardAbout.${key}`, { defaultValue: english[key] });
  words.label = (value, fallback) => t(`heardAbout.option.${value}`, { defaultValue: fallback });
  return words;
}
// </brand>

const ENGLISH = {
  title: 'How did you first hear about us?',
  hint: 'Pick the closest answer. It helps us see how people find us.',
  otherLabel: 'Where did you hear about us?',
  otherHint: 'For example, a podcast or a newsletter',
  save: 'Save',
  saving: 'Saving',
  thanks: 'Thanks. That helps us.',
  failed: 'Could not save your answer. Try again.',
};

const MOVES = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** The options as one row of tab stops: arrow keys, Home and End move between them. */
function Choices({ options, picked, busy, copy, titleId, onPick }) {
  const root = useRef(null);
  const [cursor, setCursor] = useState(0);
  const move = (event, at) => {
    let next;
    if (event.key in MOVES) next = (at + MOVES[event.key] + options.length) % options.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = options.length - 1;
    else return;
    event.preventDefault();
    setCursor(next);
    const buttons = root.current ? root.current.querySelectorAll('.ct-heard__choice') : [];
    if (buttons[next]) buttons[next].focus();
  };
  const at = Math.min(cursor, options.length - 1);
  return html`
    <div class="ct-heard__choices" role="group" aria-labelledby=${titleId} ref=${root}>
      ${options.map((option, index) => html`
        <${Btn}
          key=${option.value}
          tone=${picked === option.value ? 'solid' : 'plain'}
          class=${picked === option.value ? 'ct-heard__choice is-picked' : 'ct-heard__choice'}
          tabindex=${index === at ? 0 : -1}
          aria-disabled=${busy ? 'true' : undefined}
          aria-expanded=${option.value === 'other' ? String(picked === 'other') : undefined}
          aria-controls=${option.value === 'other' ? 'ct-heard-other' : undefined}
          onFocus=${() => setCursor(index)}
          onKeyDown=${(event) => move(event, index)}
          onClick=${() => onPick(option.value)}
        >${copy.label(option.value, option.label)}<//>
      `)}
    </div>
  `;
}

/** The words under Other. Enter or Save sends them; Escape goes back to the options. */
function OtherField({ value, busy, copy, inputId, onChange, onSend, onCancel }) {
  const input = useRef(null);
  useEffect(() => {
    if (input.current) input.current.focus();
  }, []);
  const ready = cleanOther(value) !== '';
  return html`
    <form
      id="ct-heard-other"
      class="ct-heard__other"
      onSubmit=${(event) => {
        event.preventDefault();
        if (ready) onSend();
      }}
    >
      <label class="ct-heard__sr" for=${inputId}>${copy.otherLabel}</label>
      <input
        id=${inputId}
        ref=${input}
        class=${`${INPUT_CLASS} ct-heard__input`}
        type="text"
        value=${value}
        maxlength=${OTHER_MAX}
        placeholder=${copy.otherHint}
        autocomplete="off"
        enterkeyhint="send"
        readonly=${busy}
        onInput=${(event) => onChange(event.currentTarget.value)}
        onKeyDown=${(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onCancel();
          }
        }}
      />
      <${Btn} tone="solid" type="submit" class="ct-heard__save" aria-disabled=${busy || !ready ? 'true' : undefined}>${busy ? copy.saving : copy.save}<//>
    </form>
  `;
}

/**
 * `invoiceId` and `invoiceNumber` name the order. `own` says this browser is
 * the buyer's own (a page that knows passes true); left out, the card works it
 * out from what this browser remembers and from `paidAt` and `createdAt`.
 * Mount it with `key=${invoiceNumber}`: it decides whether to show once, when
 * it mounts.
 */
export function HeardAbout({ invoiceId, invoiceNumber, own, paidAt, createdAt }) {
  const copy = useCopy(ENGLISH);
  const [phase, setPhase] = useState(() => {
    if (invoiceId === undefined || invoiceId === null || !invoiceNumber || wasAsked(invoiceNumber)) return 'none';
    const mine = own === undefined ? isOwnOrder({ invoiceId, invoiceNumber, paidAt, createdAt }) : Boolean(own);
    return mine ? 'ask' : 'none';
  });
  const [options, setOptions] = useState(OPTIONS);
  const [picked, setPicked] = useState('');
  const [words, setWords] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const sending = useRef(false);
  const alive = useRef(true);
  const thanks = useRef(null);
  const card = useRef(null);
  const titleId = `ct-heard-title-${invoiceId}`;

  useEffect(() => {
    alive.current = true;
    if (phase !== 'ask') return undefined;
    markAsked(invoiceNumber, 'shown');
    loadQuestion(api, invoiceId).then((question) => {
      if (!alive.current || sending.current) return;
      if (question.state === 'none') setPhase((now) => (now === 'ask' ? 'none' : now));
      else setOptions(question.options);
    });
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (phase !== 'thanks') return undefined;
    if (thanks.current) thanks.current.focus();
    const timer = setTimeout(() => setPhase('none'), THANKS_MS);
    return () => clearTimeout(timer);
  }, [phase]);

  if (phase === 'none') return null;

  if (phase === 'thanks') {
    return html`
      <section class="ct-heard ct-heard--done">
        <p class="ct-heard__thanks" role="status" tabindex="-1" ref=${thanks}>${copy.thanks}</p>
      </section>
    `;
  }

  const send = async (source, detail = '') => {
    if (sending.current) return;
    const answer = answerFor(source, detail, options);
    if (!answer) return;
    sending.current = true;
    setPicked(source);
    setBusy(true);
    setFailed(false);
    try {
      await saveAnswer(api, invoiceId, answer);
      markAsked(invoiceNumber, 'answered');
      if (alive.current) setPhase('thanks');
    } catch (err) {
      // A support session cannot answer for the customer, and asking again will not change that.
      if (alive.current) {
        if (Number(err?.status) === 403) setPhase('none');
        else setFailed(true);
      }
    } finally {
      sending.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const pick = (value) => {
    if (sending.current) return;
    if (value === 'other') {
      setPicked('other');
      setFailed(false);
      return;
    }
    send(value);
  };

  const backToOptions = () => {
    setPicked('');
    setFailed(false);
    const other = card.current ? card.current.querySelector('[aria-controls="ct-heard-other"]') : null;
    if (other) other.focus();
  };

  return html`
    <section class="ct-heard" aria-labelledby=${titleId} aria-busy=${busy ? 'true' : undefined} ref=${card}>
      <h2 class="ct-heard__title" id=${titleId}>${copy.title}</h2>
      <p class="ct-heard__hint">${copy.hint}</p>
      <${Choices} options=${options} picked=${picked} busy=${busy} copy=${copy} titleId=${titleId} onPick=${pick} />
      ${picked === 'other' && html`
        <${OtherField}
          value=${words}
          busy=${busy}
          copy=${copy}
          inputId=${`ct-heard-other-input-${invoiceId}`}
          onChange=${setWords}
          onSend=${() => send('other', words)}
          onCancel=${backToOptions}
        />
      `}
      ${failed && html`<p class="ct-heard__error" role="alert">${copy.failed}</p>`}
    </section>
  `;
}

/**
 * The same card for the free order this browser has just placed: the page the
 * buyer lands on has no invoice of its own, so this reads which one to ask
 * about from `lib/heard-about.js` when it mounts, and draws nothing when there
 * is none. Give it the service id or the server uuid of the page, or neither
 * to ask about the newest free order.
 */
export function HeardAboutAfterFreeOrder({ serviceId, uuid }) {
  const [pending] = useState(() => pendingFreeOrder({ serviceId, uuid }));
  if (!pending) return null;
  return html`<${HeardAbout} invoiceId=${pending.invoiceId} invoiceNumber=${pending.invoiceNumber} own=${true} />`;
}
