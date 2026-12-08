/**
 * How to Join: the sidebar dialog on every panel tab.
 *
 * Live layout: shareable address, the edition port cards, then an Advanced
 * fold with a custom subdomain editor (owners, when one is already set) and
 * the primary allocation as a direct IP. The join host is the brand base
 * domain from the server payload, never a hardcoded hostname.
 *
 * Which port cards show follows the server: Java 25565 on a Java server,
 * Bedrock 19132 on a Bedrock one, both only while Bedrock crossplay (Geyser)
 * is on. That comes from `software.join` (`joinEditions` over the software
 * context the panel page loads); until it has been read, both cards stay.
 * While Geyser is installing, the Bedrock card says so instead of a port. Once
 * crossplay has a direct `host:port` for Bedrock players, it gets a row of its
 * own, and the primary allocation row says it is the Java one.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { CopyChip, PanelDialog } from '../components/panel-dialog.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { asAllocationList } from '../lib/network.js';
import {
  hostedParts,
  isCurrentSubdomain,
  normalizeSubdomainInput,
  subdomainErrorKey,
  subdomainLooksValid,
} from '../lib/settings.js';
import { EDITION_ICONS, bedrockJoinDetails } from '../lib/software.js';
import { useSoftwareContext } from '../lib/software-context.js';

const html = htm.bind(h);

const JAVA_PORT = '25565';
const BEDROCK_PORT = '19132';
/** Before the software context has answered: what the dialog always showed. */
const EVERY_EDITION = { java: true, bedrock: true, bedrockPort: null };

/**
 * The sentence for a join address the API refused. `message` is the detail of
 * a refused save or the reason of an availability answer, and `status` is the
 * HTTP status of a refused save. Advanced Settings (server-settings.js) keeps the
 * same function, so a cause reads the same in both places.
 */
function explainSubdomain(tt, message, status) {
  const key = subdomainErrorKey(message, status);
  if (key === 'serverDetail.subdomainRequired') return tt('serverDetail.subdomainRequired');
  if (key === 'serverDetail.subdomainLength') return tt('serverDetail.subdomainLength');
  if (key === 'serverDetail.subdomainTaken') return tt('serverDetail.subdomainTaken');
  if (key === 'serverDetail.invalidSubdomainFormat') return tt('serverDetail.invalidSubdomainFormat');
  if (key === 'serverDetail.subdomainReserved') return tt('serverDetail.subdomainReserved', { defaultValue: 'That name is reserved. Choose another.' });
  if (key === 'serverDetail.subdomainDigitsOnly') return tt('serverDetail.subdomainDigitsOnly', { defaultValue: 'A join address needs at least one letter.' });
  if (key === 'serverDetail.subdomainNoAddress') return tt('serverDetail.subdomainNoAddress', { defaultValue: 'This server has no join address to rename. Contact support to ask for one.' });
  if (key === 'serverDetail.subdomainTooManyAttempts') return tt('serverDetail.subdomainTooManyAttempts', { defaultValue: 'Too many attempts. Wait a minute, then try again.' });
  if (key === 'serverDetail.subdomainNotAllowed') return tt('serverDetail.subdomainNotAllowed', { defaultValue: 'You are not allowed to change the join address of this server. Ask the server owner for access.' });
  if (key === 'serverDetail.subdomainFailedDetail') return tt('serverDetail.subdomainFailedDetail', { detail: String(message).trim().slice(0, 200), defaultValue: 'We could not change the join address. If you contact support, send them this message: {{detail}}' });
  return tt('serverDetail.failedToUpdateSubdomain');
}

/** The sentence for a save that failed. Only an answer from the server has a detail worth showing. */
function explainSaveError(tt, error) {
  return explainSubdomain(tt, error?.status ? formatApiError(error) : '', error?.status);
}

/** The sentence for an availability check that got no answer. */
function explainCheckError(tt, error) {
  if (error?.status === 429) return explainSubdomain(tt, '', 429);
  return tt('serverDetail.subdomainCheckFailed', { defaultValue: 'We could not check that name.' });
}

function PortCard({ title, portLabel, port, pending = '', note, tone, icon, copiedField, onCopy }) {
  return html`
    <div class=${tone === 'bedrock' ? 'mcsh-join-card mcsh-join-card--bedrock' : 'mcsh-join-card'}>
      <div class="mcsh-join-card__head">
        <span class=${tone === 'bedrock' ? 'mcsh-join-card__mark mcsh-join-card__mark--bedrock' : 'mcsh-join-card__mark'}>
          <img src=${icon} alt="" width="14" height="14" />
        </span>
        <span>${title}</span>
      </div>
      <div class="mcsh-join-card__row">
        <div>
          <span class="mcsh-join-kicker">${portLabel}</span>
          ${pending
            ? html`<p class="mcsh-join-muted">${pending}</p>`
            : html`<p class="mcsh-join-mono">${port}</p>`}
        </div>
        ${!pending
          && html`<${CopyChip} text=${port} field=${tone === 'bedrock' ? 'bedrock-port' : 'java-port'} copiedField=${copiedField} onCopy=${onCopy} />`}
      </div>
      <p class="mcsh-join-note">${note}</p>
    </div>
  `;
}

export function HowToJoin({ uuid, server, software, onClose, onSaved }) {
  const tt = useT('server');
  const hosted = hostedParts(server);
  const owner = server?.is_owner !== false;
  const suffix = hosted.base_domain ? `.${hosted.base_domain}` : '';
  const address = hosted.fqdn || '';
  const join = software?.join || EVERY_EDITION;
  // Crossplay answers Bedrock on the edge's own Bedrock port, which is 19132
  // unless the platform has moved it; a Bedrock server is always on 19132.
  const bedrockPort = String(join.bedrockPort || BEDROCK_PORT);
  const oneCard = join.java !== join.bedrock;
  const { data: context } = useSoftwareContext(uuid);
  const { direct: bedrockDirect, installing: bedrockInstalling } = bedrockJoinDetails(context);

  const [copied, setCopied] = useState(null);
  const [advanced, setAdvanced] = useState(false);
  const [allocations, setAllocations] = useState(null);
  const [editing, setEditing] = useState(false);
  const [subValue, setSubValue] = useState(hosted.subdomain);
  const [subStatus, setSubStatus] = useState(hosted.subdomain ? 'available' : 'idle');
  const [subError, setSubError] = useState('');
  const [subSaving, setSubSaving] = useState(false);
  // Counts the presses of Try again, so the check below runs once more.
  const [checkRun, setCheckRun] = useState(0);

  useEffect(() => {
    if (!uuid) return undefined;
    let alive = true;
    api
      .get(`portal/servers/${uuid}/allocations`)
      .then((data) => {
        if (alive) setAllocations(asAllocationList(data).items);
      })
      .catch(() => {
        if (alive) setAllocations([]);
      });
    return () => {
      alive = false;
    };
  }, [uuid]);

  useEffect(() => {
    if (!editing) return undefined;
    const value = normalizeSubdomainInput(subValue);
    if (!value) {
      setSubStatus('idle');
      setSubError('');
      return undefined;
    }
    if (isCurrentSubdomain(value, hosted.subdomain)) {
      setSubStatus('available');
      setSubError('');
      return undefined;
    }
    if (!subdomainLooksValid(value)) {
      setSubStatus('invalid');
      setSubError(
        value.length < 3 || value.length > 28
          ? tt('serverDetail.subdomainLength')
          : tt('serverDetail.invalidSubdomainFormat'),
      );
      return undefined;
    }
    setSubStatus('checking');
    setSubError('');
    // An answer for a name the customer has since changed is dropped.
    let alive = true;
    const timer = setTimeout(() => {
      api
        .post('storefront/gameproxy/availability', null, { query: { subdomain: value } })
        .then((res) => {
          if (!alive) return;
          const free = res?.available ?? res?.is_available ?? false;
          if (isCurrentSubdomain(value, hosted.subdomain) || free) {
            setSubStatus('available');
            setSubError('');
          } else {
            // The answer says why, in the words a refused save uses for the same cause.
            setSubStatus('unavailable');
            setSubError(res?.reason ? explainSubdomain(tt, res.reason) : tt('serverDetail.subdomainTaken'));
          }
        })
        .catch((error) => {
          if (!alive) return;
          // Save stays off until a check succeeds, so say why and offer another try.
          setSubStatus('error');
          setSubError(explainCheckError(tt, error));
        });
    }, 400);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [subValue, editing, hosted.subdomain, checkRun]);

  function copy(text, field) {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(field);
      setTimeout(() => setCopied(null), 2000);
    }).catch(() => {});
  }

  function cancelEdit() {
    setEditing(false);
    setSubValue(hosted.subdomain);
    setSubStatus(hosted.subdomain ? 'available' : 'idle');
    setSubError('');
  }

  async function saveSubdomain() {
    const value = normalizeSubdomainInput(subValue);
    if (subStatus !== 'available' || subSaving) return;
    setSubSaving(true);
    setSubError('');
    try {
      await api.patch(`portal/servers/${uuid}/subdomain`, { subdomain: value });
      setEditing(false);
      onSaved?.();
    } catch (err) {
      setSubError(explainSaveError(tt, err));
    } finally {
      setSubSaving(false);
    }
  }

  const primary = (allocations || []).find((row) => row.is_primary) || (allocations || [])[0] || null;
  const direct = primary ? primary.address : '';

  return html`
    <${PanelDialog} title=${tt('howToJoin.title')} onClose=${onClose}>
      <div class="mcsh-join">
        ${!address
          && html`
            <div class="mcsh-join-hint">
              <p>${tt('howToJoin.setSubdomainHint')}</p>
            </div>
          `}

        <div>
          <span class="mcsh-join-kicker">${tt('howToJoin.serverAddress')}</span>
          <div class="mcsh-join-address">
            ${address
              ? html`<p class="mcsh-join-mono">${address}</p>`
              : html`<p class="mcsh-join-empty">${tt('howToJoin.noSubdomain')}</p>`}
            ${address
              && html`<${CopyChip} text=${address} field="address" copiedField=${copied} onCopy=${copy} />`}
          </div>
        </div>

        <div class=${oneCard ? 'mcsh-join-ports mcsh-join-ports--one' : 'mcsh-join-ports'}>
          ${join.java
            && html`
              <${PortCard}
                title=${tt('howToJoin.javaEdition')}
                portLabel=${tt('howToJoin.port')}
                port=${JAVA_PORT}
                note=${tt('howToJoin.javaPortNote')}
                tone="java"
                icon=${EDITION_ICONS.java}
                copiedField=${copied}
                onCopy=${copy}
              />
            `}
          ${join.bedrock
            && html`
              <${PortCard}
                title=${tt('howToJoin.bedrockEdition')}
                portLabel=${tt('howToJoin.port')}
                port=${bedrockPort}
                pending=${bedrockInstalling ? tt('crossplay.installing') : ''}
                note=${tt('howToJoin.bedrockPortNote')}
                tone="bedrock"
                icon=${EDITION_ICONS.bedrock}
                copiedField=${copied}
                onCopy=${copy}
              />
            `}
        </div>

        ${bedrockDirect
          && html`
            <div class="mcsh-join-box">
              <span class="mcsh-join-kicker">${tt('howToJoin.bedrockDirect')}</span>
              <div class="mcsh-join-address">
                <p class="mcsh-join-mono">${bedrockDirect}</p>
                <${CopyChip} text=${bedrockDirect} field="bedrock-direct" copiedField=${copied} onCopy=${copy} />
              </div>
              <p class="mcsh-join-note">${tt('howToJoin.bedrockDirectNote')}</p>
            </div>
          `}

        <div class="mcsh-join-adv">
          <button type="button" class="mcsh-join-adv__toggle" onClick=${() => setAdvanced((v) => !v)}>
            <${Icon} name="chevron-down" size=${14} class=${advanced ? 'mcsh-join-adv__chev is-open' : 'mcsh-join-adv__chev'} />
            ${tt('howToJoin.advanced')}
          </button>

          ${advanced
            && html`
              <div class="mcsh-join-adv__body">
                ${address && owner
                  && html`
                    <div class="mcsh-join-box">
                      <span class="mcsh-join-kicker">${tt('howToJoin.changeSubdomain')}</span>
                      ${editing
                        ? html`
                            <div class="mcsh-join-sub">
                              <div class="mcsh-join-sub__row">
                                <div class="mcsh-join-sub__field">
                                  <input
                                    class="mcsh-join-input"
                                    type="text"
                                    maxlength="28"
                                    value=${subValue}
                                    placeholder=${tt('subdomain.placeholder')}
                                    onInput=${(e) => setSubValue(normalizeSubdomainInput(e.target.value))}
                                  />
                                  <span class="mcsh-join-sub__status">
                                    ${subStatus === 'checking'
                                      && html`<${Icon} name="loader" size=${14} class="mcsh-join-spin" />`}
                                    ${subStatus === 'available'
                                      && html`<${Icon} name="check" size=${14} class="mcsh-join-ok" />`}
                                    ${subStatus === 'unavailable'
                                      && html`<${Icon} name="x" size=${14} class="mcsh-join-bad" />`}
                                  </span>
                                </div>
                                ${suffix && html`<span class="mcsh-join-suffix">${suffix}</span>`}
                              </div>
                              ${subError && html`
                                <p class="mcsh-join-err" role=${subStatus === 'error' ? 'alert' : null}>
                                  ${subError}
                                  ${subStatus === 'error' && html`${' '}<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => setCheckRun((n) => n + 1)}>${tt('common:actions.tryAgain', { defaultValue: 'Try again' })}</button>`}
                                </p>
                              `}
                              <div class="mcsh-join-sub__actions">
                                <button
                                  type="button"
                                  class="mcsh-join-save"
                                  disabled=${subStatus !== 'available' || subSaving}
                                  onClick=${saveSubdomain}
                                >
                                  ${subSaving ? tt('subdomain.saving') : tt('subdomain.save')}
                                </button>
                                <button
                                  type="button"
                                  class="mcsh-join-cancel"
                                  disabled=${subSaving}
                                  onClick=${cancelEdit}
                                >
                                  ${tt('subdomain.cancel')}
                                </button>
                              </div>
                            </div>
                          `
                        : html`
                            <div class="mcsh-join-sub__view">
                              <span class="mcsh-join-mono">${hosted.subdomain}</span>
                              ${suffix && html`<span class="mcsh-join-suffix">${suffix}</span>`}
                              <button
                                type="button"
                                class="mcsh-join-edit"
                                onClick=${() => setEditing(true)}
                              >
                                <${Icon} name="pencil" size=${14} />
                              </button>
                            </div>
                          `}
                    </div>
                  `}

                <div class="mcsh-join-box">
                  <span class="mcsh-join-kicker">${tt(bedrockDirect ? 'howToJoin.javaDirectConnection' : 'howToJoin.directConnection')}</span>
                  ${direct
                    ? html`
                        <div class="mcsh-join-address">
                          <p class="mcsh-join-mono">${direct}</p>
                          <${CopyChip} text=${direct} field="direct" copiedField=${copied} onCopy=${copy} />
                        </div>
                      `
                    : html`<p class="mcsh-join-muted">${tt('howToJoin.noAllocations')}</p>`}
                  <p class="mcsh-join-note">${tt('howToJoin.directConnectionNote')}</p>
                </div>
              </div>
            `}
        </div>
      </div>
    <//>
  `;
}
