/**
 * What a customer reads while the machine their server lives on is not
 * answering (`lib/server-outage.js` has the rule, DESIGN.md the placement).
 *
 * Two stages. `checking` is one light line: we cannot reach the machine yet
 * and are looking. Once the outage is confirmed the notice names it, says
 * whether the team has been alerted (only when the API says so, in
 * `team_notified`), says since when, and says there is nothing to do.
 *
 * The copy is the panel's own, in every language, built from the block's
 * `reason` and `team_notified`. It names a machine and nothing else, asks
 * nobody to try again, and promises nothing about the server or its files.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { dateTime } from '../lib/format.js';
import { outageOf, outageStart } from '../lib/server-outage.js';
import { Alert, EmptyState } from './ui.js';

const html = htm.bind(h);

/**
 * The sentences for a confirmed outage: `{ title, state, body, since, icon }`.
 * `state` is what we are doing about it, and is empty for planned work, which
 * nobody was alerted about. `since` is empty when the block gives no time.
 */
export function outageWords(tt, outage) {
  const planned = outage?.reason === 'maintenance';
  const title = planned ? tt('outage.maintenanceTitle') : tt('outage.title');
  const alerted = outage?.team_notified === true ? tt('outage.teamAlerted') : tt('outage.stillChecking');
  const state = planned ? '' : alerted;
  const started = outageStart(outage);
  return {
    title,
    state,
    body: [state, tt('outage.nothingToDo')].filter(Boolean).join(' '),
    since: started ? tt('outage.since', { time: dateTime(started) }) : '',
    icon: planned ? 'wrench' : 'server',
  };
}

/**
 * Above every tab of the server page: nothing while the machine answers, one
 * light line while we are checking, the notice once the outage is confirmed.
 * `holder` is anything that carries the block, or the block's own holder
 * `{ outage }`.
 */
export function OutageNotice({ holder }) {
  const tt = useT('server');
  const outage = outageOf(holder);
  if (!outage) return null;
  if (outage.active !== true) {
    return html`
      <div class="mcsh-outage-checking" role="status">
        <${Alert} tone="info">${tt('outage.checking')}<//>
      </div>
    `;
  }
  const words = outageWords(tt, outage);
  return html`
    <div class="mcsh-hold mcsh-hold--outage" role="status">
      <span class="mcsh-hold__mark"><${Icon} name=${words.icon} size=${16} /></span>
      <div class="mcsh-hold__copy">
        <strong>${words.title}</strong>
        <span>${words.body}</span>
        ${/* The sidebar says this under its power buttons. Under 1024px there is no sidebar, so the notice does. */ ''}
        <span class="mcsh-hold__off">${tt('outage.actionsOff')}</span>
        ${words.since && html`<span class="mcsh-hold__since">${words.since}</span>`}
      </div>
    </div>
  `;
}

/** In place of a tab that needs the machine (the files), while the outage is confirmed. */
export function OutageTab({ holder }) {
  const tt = useT('server');
  const outage = outageOf(holder);
  if (!outage || outage.active !== true) return null;
  const words = outageWords(tt, outage);
  return html`
    <${EmptyState} icon=${words.icon} title=${words.title}>
      ${[words.state, tt('outage.actionsOff')].filter(Boolean).join(' ')}
    <//>
  `;
}
