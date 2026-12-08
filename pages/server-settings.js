/**
 * The naming half of Advanced Settings: the General tab's two rows (display
 * name, and the server address with its subdomain) and the Custom domain
 * tab's card, which the external server page shows too.
 *
 * The address is one row, not two: the old Network tab showed the hostname
 * read-only and the old Server Settings tab showed the same hostname again
 * with a pencil beside it. Here the address players type is shown once, with
 * Copy and Change on it. Public listing visibility and tags live on the
 * Community tab, the same place Minehost keeps them. Reinstall lives on the
 * dashboard.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { showToast } from '../components/toast.js';
import { PanelDialog } from '../components/panel-dialog.js';
import { OverlayCancel } from '../components/presence.js';
import { refreshServices } from '../lib/services-store.js';
import { dateTime } from '../lib/format.js';
import { useResource } from '../lib/panel-resource.js';
import { allows } from '../lib/subusers.js';
import { SERVER_NAME_MAX, SERVER_NAME_MIN, normalizeServerName, serverNameProblem } from '../lib/server-name.js';
import {
  composeCustomHostname,
  composeFqdn,
  expectedRecord,
  hasNoJoinAddress,
  hostedParts,
  isBrandCustomDomain,
  isCurrentSubdomain,
  linkProblem,
  normalizeLabel,
  normalizeRootDomain,
  normalizeSubdomainInput,
  presentCustomDomain,
  subdomainErrorKey,
  subdomainLooksValid,
} from '../lib/settings.js';

const html = htm.bind(h);
const t = useT('server');

const DNS_HELP = 'https://developers.cloudflare.com/dns/manage-dns-records/how-to/create-dns-records/';

/**
 * The sentence for a join address the API refused. `message` is the detail of
 * a refused save or the reason of an availability answer, and `status` is the
 * HTTP status of a refused save. How to Join (server-join.js) keeps the same
 * function, so a cause reads the same in both places.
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

/**
 * The vanity-CNAME card. Hosted servers key it by container uuid; an external
 * server passes its own portal path in `apiBase`, since the same rows and the
 * same DNS check serve both.
 *
 * `bare` is how Advanced Settings shows it, as the whole of its Custom domain
 * tab. The title row goes, since the tab above it carries the name; the intro
 * stands as the lead line, and the two steps sit side by side once there is
 * room.
 *
 * Linking never fails on DNS: a record the resolvers cannot see yet is saved
 * as pending and the platform keeps checking. The card says which state the
 * name is in, what record to keep published, and offers Check now and Unlink.
 */
export function CustomDomainCard({ uuid, server, onToast, apiBase, bare = false }) {
  const domainPath = apiBase
    ? `${apiBase}/custom-domain`
    : `portal/servers/${uuid}/custom-domain`;
  const verifyPath = apiBase
    ? `${apiBase}/custom-domain/verify`
    : `portal/servers/${uuid}/custom-domain/verify`;
  const hosted = hostedParts(server);
  // Read through the panel's cache: a visit after the first draws the card at
  // once, and a change puts its answer in for the next visit as well.
  const domainRes = useResource(
    domainPath,
    () => api.get(domainPath)
      .then((data) => presentCustomDomain(data, hosted.fqdn))
      .catch(() => presentCustomDomain(null, hosted.fqdn)),
  );
  const row = domainRes.data;
  const setRow = domainRes.setData;
  const loading = !row;
  const [domain, setDomain] = useState('');
  // `play` is what nearly everyone wants and what every provider accepts; the
  // apex and a wildcard are a click away under Advanced.
  const [label, setLabel] = useState('play');
  const [advanced, setAdvanced] = useState(false);
  const [include, setInclude] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [copied, setCopied] = useState(false);
  const [formError, setFormError] = useState('');
  const [written, setWritten] = useState(false);
  const owner = server?.is_owner !== false;

  const target = row?.expected_cname_target || hosted.fqdn;
  const base = hosted.base_domain;
  const record = expectedRecord(domain, label, target);
  const problem = domain.trim() ? linkProblem(domain, label) : null;

  async function copyTarget() {
    if (!target) return;
    try {
      await navigator.clipboard.writeText(target);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard can be denied */
    }
  }

  // Flip whether the public list shows the vanity name. A customer used to
  // have to unlink and relink to change it, and lose the verified CNAME.
  async function toggleListing(next) {
    if (!owner || busy) return;
    setBusy(true);
    setFormError('');
    try {
      const data = await api.patch(domainPath, { include_in_list: Boolean(next) });
      setRow(presentCustomDomain(data, target));
    } catch (err) {
      // Shown beside the checkbox: the onToast wrappers on both pages drop
      // the kind, so a failure sent through them read as a success toast.
      setFormError(formatApiError(err) || t('customDomain.failedToUpdateListing'));
    } finally {
      setBusy(false);
    }
  }

  async function linkDomain() {
    const root = normalizeRootDomain(domain);
    const problemKey = linkProblem(root, label);
    if (problemKey) {
      setFormError(t(`customDomain.${problemKey}`));
      return;
    }
    if (isBrandCustomDomain(root, base)) {
      setFormError(t('customDomain.baseDomainsCannotBeLinked', { base }));
      return;
    }
    setBusy(true);
    setFormError('');
    try {
      const data = await api.post(domainPath, {
        domain: root,
        subdomain: normalizeLabel(label),
        include_in_list: include,
      });
      const next = presentCustomDomain(data, target);
      setRow(next);
      setWritten(Boolean(next.record_written));
      onToast?.(next.verification_status === 'verified' ? t('customDomain.linked') : t('customDomain.linkedPending'));
    } catch (err) {
      setFormError(formatApiError(err) || t('customDomain.failedToLink'));
    } finally {
      setBusy(false);
    }
  }

  async function checkNow() {
    if (!owner || checking) return;
    setChecking(true);
    setFormError('');
    try {
      const data = await api.post(verifyPath, {});
      setRow(presentCustomDomain(data, target));
    } catch (err) {
      setFormError(formatApiError(err) || t('customDomain.failedToCheck'));
    } finally {
      setChecking(false);
    }
  }

  async function unlinkDomain() {
    setBusy(true);
    setFormError('');
    try {
      const data = await api.delete(domainPath);
      setRow(presentCustomDomain(data, hosted.fqdn));
      setWritten(false);
      setConfirmUnlink(false);
      onToast?.(t('customDomain.unlinked'));
    } catch (err) {
      setFormError(formatApiError(err) || t('customDomain.failedToUnlink'));
      setConfirmUnlink(false);
    } finally {
      setBusy(false);
    }
  }

  const shell = bare ? 'mcsh-set-card mcsh-set-cd mcsh-set-cd--bare' : 'mcsh-set-card mcsh-set-cd';

  if (loading) {
    return html`
      <div class=${shell} aria-busy="true">
        <div class="mcsh-skel mcsh-set-cd-skel" role="status" aria-label=${t('customDomain.loading')}></div>
      </div>
    `;
  }

  const statusBadge = html`
    ${row?.verification_status === 'verified' && html`<span class="mcsh-set-badge mcsh-set-badge--ok">${t('customDomain.verified')}</span>`}
    ${row?.verification_status === 'failed' && html`<span class="mcsh-set-badge mcsh-set-badge--err">${t('customDomain.failed')}</span>`}
    ${row?.verification_status === 'pending' && html`<span class="mcsh-set-badge mcsh-set-badge--warn">${t('customDomain.pending')}</span>`}
  `;

  if (row?.linked) {
    const host = row.hostname || composeCustomHostname(row.domain, row.subdomain);
    const kept = expectedRecord(row.domain, row.subdomain, target);
    const status = row.verification_status;
    const targetChanged = status === 'pending' && /hosted address changed/i.test(row.last_error || '');
    const lastSeen = row.last_verified_at ? dateTime(row.last_verified_at) : '';
    const lastChecked = row.last_checked_at ? dateTime(row.last_checked_at) : '';
    return html`
      <div class=${shell}>
        ${!bare && html`
          <div class="mcsh-set-cd-head">
            <div class="mcsh-set-cd-title">
              <${Icon} name="link" size=${16} />
              <h3>${t('customDomain.title')}</h3>
              ${statusBadge}
            </div>
          </div>
        `}
        <div class="mcsh-set-cd-body">
          <div class="mcsh-set-sub-addr">
            <span class="mcsh-set-mono">${host}</span>
            ${bare && statusBadge}
          </div>

          ${status === 'verified' && html`
            <p class="mcsh-set-cd-status mcsh-set-cd-status--ok">
              ${t('customDomain.statusVerified')}${lastSeen ? ` ${t('customDomain.lastSeen', { when: lastSeen })}` : ''}
            </p>
          `}
          ${status === 'pending' && targetChanged && html`
            <p class="mcsh-set-cd-status mcsh-set-cd-status--warn">
              ${t('customDomain.statusTargetChanged', { target })}
            </p>
          `}
          ${status === 'pending' && !targetChanged && html`
            <p class="mcsh-set-cd-status mcsh-set-cd-status--warn">
              ${t('customDomain.statusPending')}${lastChecked ? ` ${t('customDomain.lastChecked', { when: lastChecked })}` : ''}
            </p>
          `}
          ${status === 'failed' && html`
            <p class="mcsh-set-cd-status mcsh-set-cd-status--err">
              ${lastSeen ? t('customDomain.statusFailedSince', { when: lastSeen }) : t('customDomain.statusFailed')}
            </p>
          `}
          ${written && status === 'verified' && html`
            <p class="mcsh-set-cd-status mcsh-set-cd-status--ok">${t('customDomain.recordWritten')}</p>
          `}

          <div class="mcsh-set-cd-step">
            <div class="mcsh-set-cd-step-head">
              <span>${t('customDomain.recordToKeep')}</span>
              <a class="mcsh-set-cd-help" href=${DNS_HELP} target="_blank" rel="noopener noreferrer">
                ${t('customDomain.help')} <${Icon} name="external-link" size=${12} />
              </a>
            </div>
            <div class="mcsh-set-cd-grid">
              <span>${t('customDomain.type')}</span><span class="mcsh-set-mono">CNAME</span>
              <span>${t('customDomain.name')}</span><span class="mcsh-set-mono">${kept.name}</span>
              <span>${t('customDomain.target')}</span>
              <div class="mcsh-set-cd-target">
                <span class="mcsh-set-mono mcsh-set-cd-target-val">${target}</span>
                <button type="button" class="mcsh-set-icon-btn" title=${t('customDomain.copyTarget')} onClick=${copyTarget}>
                  <${Icon} name=${copied ? 'check' : 'copy'} size=${14} />
                </button>
              </div>
            </div>
            ${kept.wildcard && html`<p class="mcsh-set-cd-warn">${t('customDomain.wildcardChecks', { probe: kept.probe })}</p>`}
          </div>

          ${owner
            ? html`
              <label class="mcsh-set-cd-check">
                  <input
                    type="checkbox"
                    checked=${Boolean(row.include_in_list)}
                    disabled=${busy}
                    onChange=${(e) => toggleListing(e.target.checked)}
                  />
                  <span>
                    <span class="mcsh-set-cd-check-title">${t('customDomain.showInPublicList')}</span>
                  </span>
                </label>
            `
            : null}
          <p class="mcsh-set-hint">
            ${row.include_in_list
              ? t('customDomain.publicListShowsHost', { host })
              : t('customDomain.publicListShowsHosted')}
          </p>
          ${formError && html`
            <div class="mcsh-set-cd-err">
              <${Icon} name="alert-triangle" size=${16} />
              <p>${formError}</p>
            </div>
          `}
          ${owner && html`
            <div class="mcsh-set-cd-actions">
              <button type="button" class="mcsh-set-cd-btn" disabled=${checking || busy} onClick=${checkNow}>
                ${checking
                  ? html`<${Icon} name="loader" size=${14} class="mcsh-spin-icon" /> ${t('customDomain.checking')}`
                  : html`<${Icon} name="refresh-cw" size=${14} /> ${t('customDomain.checkNow')}`}
              </button>
              <button type="button" class="mcsh-set-cd-btn mcsh-set-cd-btn--danger" disabled=${busy || checking} onClick=${() => setConfirmUnlink(true)}>
                <${Icon} name="unlink" size=${14} /> ${t('customDomain.unlink')}
              </button>
            </div>
          `}
        </div>
        ${confirmUnlink && html`
          <${PanelDialog}
            title=${t('customDomain.unlinkTitle')}
            tone="danger"
            busy=${busy}
            mark=${html`<span class="mcsh-pd-mark mcsh-pd-mark--danger"><${Icon} name="unlink" size=${20} /></span>`}
            onClose=${() => !busy && setConfirmUnlink(false)}
            footer=${html`
              <${OverlayCancel} class="mcsh-del-cancel" disabled=${busy}>${t('customDomain.cancel')}<//>
              <button type="button" class="mcsh-del-go" disabled=${busy} onClick=${unlinkDomain}>
                ${busy ? t('customDomain.unlinking') : t('customDomain.unlink')}
              </button>
            `}
          >
            <p class="mcsh-set-hint" style="margin:0">${t('customDomain.unlinkBody', { host, target })}</p>
          <//>
        `}
      </div>
    `;
  }

  return html`
    <div class=${shell}>
      <div class="mcsh-set-cd-head">
        ${!bare && html`
          <div class="mcsh-set-cd-title">
            <${Icon} name="link" size=${16} />
            <h3>${t('customDomain.title')}</h3>
            <span class="mcsh-set-badge mcsh-set-badge--opt">${t('customDomain.optional')}</span>
          </div>
        `}
        <p class="mcsh-set-hint">
          ${bare && html`<span class="mcsh-set-badge mcsh-set-badge--opt mcsh-set-cd-lead-badge">${t('customDomain.optional')}</span>`}
          ${t('customDomain.introBefore')} <span class="mcsh-set-mono">play.yourdomain.com</span>${t('customDomain.introAfter')}
        </p>
      </div>
      <div class=${bare ? 'mcsh-set-cd-body mcsh-set-cd-body--split' : 'mcsh-set-cd-body'}>
        <div class="mcsh-set-cd-step">
          <div class="mcsh-set-cd-step-head">
            <span>${t('customDomain.step1')}</span>
            <a class="mcsh-set-cd-help" href=${DNS_HELP} target="_blank" rel="noopener noreferrer">
              ${t('customDomain.help')} <${Icon} name="external-link" size=${12} />
            </a>
          </div>
          <div class="mcsh-set-cd-grid">
            <span>${t('customDomain.type')}</span><span class="mcsh-set-mono">CNAME</span>
            <span>${t('customDomain.name')}</span>
            <span class="mcsh-set-mono">${record.name}</span>
            <span>${t('customDomain.target')}</span>
            <div class="mcsh-set-cd-target">
              <span class="mcsh-set-mono mcsh-set-cd-target-val">${target}</span>
              <button type="button" class="mcsh-set-icon-btn" title=${t('customDomain.copyTarget')} onClick=${copyTarget}>
                <${Icon} name=${copied ? 'check' : 'copy'} size=${14} />
              </button>
            </div>
          </div>
          <p class="mcsh-set-hint" style="margin:0">
            ${record.hostname
              ? html`${t('customDomain.makesHostname')} <span class="mcsh-set-mono">${record.hostname}</span>`
              : t('customDomain.nameHint')}
          </p>
          ${record.apex && html`<p class="mcsh-set-cd-warn">${t('customDomain.apexNote')}</p>`}
          ${record.wildcard && record.probe && html`<p class="mcsh-set-cd-warn">${t('customDomain.wildcardChecks', { probe: record.probe })}</p>`}
          <p class="mcsh-set-hint" style="margin:0">${t('customDomain.bedrockNote')}</p>
        </div>

        <div class="mcsh-set-cd-step">
          <span class="mcsh-set-cd-step-label">${t('customDomain.step2')}</span>
          <label class="mcsh-set-field-label" for="mcsh-cd-root">${t('customDomain.yourRootDomain')}</label>
          <input
            id="mcsh-cd-root"
            class="mcsh-set-input mcsh-set-mono"
            type="text"
            maxlength="255"
            value=${domain}
            placeholder="example.com"
            autocomplete="off"
            spellcheck="false"
            disabled=${!owner || busy}
            onInput=${(e) => {
              setDomain(e.target.value);
              setFormError('');
            }}
          />
          <label class="mcsh-set-field-label" for="mcsh-cd-label">
            ${t('customDomain.subdomain')} <span class="mcsh-set-hint-inline">${t('customDomain.subdomainExample')}</span>
          </label>
          <input
            id="mcsh-cd-label"
            class="mcsh-set-input mcsh-set-mono"
            type="text"
            maxlength="63"
            value=${label}
            placeholder="play"
            autocomplete="off"
            spellcheck="false"
            disabled=${!owner || busy}
            onInput=${(e) => {
              setLabel(e.target.value);
              setFormError('');
            }}
          />
          <button type="button" class="mcsh-set-cd-adv" onClick=${() => setAdvanced((v) => !v)} aria-expanded=${advanced}>
            <${Icon} name=${advanced ? 'chevron-down' : 'chevron-right'} size=${12} /> ${t('customDomain.advanced')}
          </button>
          ${advanced && html`
            <div class="mcsh-set-cd-adv-body">
              <p class="mcsh-set-hint" style="margin:0">${t('customDomain.advancedHint')}</p>
              <div class="mcsh-set-cd-chips">
                <button type="button" class="mcsh-set-cd-chip" disabled=${!owner || busy} onClick=${() => { setLabel('@'); setFormError(''); }}>${t('customDomain.useApex')}</button>
                <button type="button" class="mcsh-set-cd-chip" disabled=${!owner || busy} onClick=${() => { setLabel('*'); setFormError(''); }}>${t('customDomain.useWildcard')}</button>
                <button type="button" class="mcsh-set-cd-chip" disabled=${!owner || busy} onClick=${() => { setLabel('play'); setFormError(''); }}>${t('customDomain.usePlay')}</button>
              </div>
            </div>
          `}
          ${problem && html`<p class="mcsh-set-cd-warn">${t(`customDomain.${problem}`)}</p>`}
          <div class="mcsh-set-cd-check-box">
            <label class="mcsh-set-cd-check">
              <input
                type="checkbox"
                checked=${include}
                disabled=${!owner || busy}
                onChange=${(e) => setInclude(e.target.checked)}
              />
              <span>
                <span class="mcsh-set-cd-check-title">${t('customDomain.showInPublicList')}</span>
                <span class="mcsh-set-hint">
                  ${t('customDomain.replacesHostedAddressWith')}
                  ${record.hostname ? html` <span class="mcsh-set-mono">${record.hostname}</span>` : ` ${t('customDomain.yourCustomDomain')}`}
                  ${' '}${t('customDomain.onThePublicServerBrowser')}
                </span>
              </span>
            </label>
          </div>
          ${formError && html`
            <div class="mcsh-set-cd-err">
              <${Icon} name="alert-triangle" size=${16} />
              <p>${formError}</p>
            </div>
          `}
          <button
            type="button"
            class="mcsh-set-cd-link"
            disabled=${!owner || busy || !domain.trim() || Boolean(problem)}
            onClick=${linkDomain}
          >
            ${busy
              ? html`<${Icon} name="loader" size=${16} class="mcsh-spin-icon" /> ${t('customDomain.verifyingDns')}`
              : html`<${Icon} name="link" size=${16} /> ${t('customDomain.linkDomain')}`}
          </button>
          <p class="mcsh-set-cd-owner">${owner ? t('customDomain.pendingHint') : t('customDomain.onlyOwnerCanLink')}</p>
        </div>
      </div>
    </div>
  `;
}

/**
 * One row of the General tab's settings list: what the setting is and does
 * on the left, the control on the right, a hairline between rows.
 */
export function SettingRow({ id, title, badge, hint, hintTone = '', children }) {
  return html`
    <div id=${id} class="mcsh-adv-item">
      <div class="mcsh-adv-item__copy">
        <h3>${title}${badge}</h3>
        <p class=${hintTone ? `mcsh-adv-item__hint ${hintTone}` : 'mcsh-adv-item__hint'}>${hint}</p>
      </div>
      <div class="mcsh-adv-item__ctrl">${children}</div>
    </div>
  `;
}

/**
 * The node the server runs on, read only: the name the status page lists, so
 * a customer can look up that machine's load and uptime. A server with no node
 * name (an external one) shows no row.
 */
export function ServerNodeRow({ server }) {
  const tt = useT('server');
  const [copied, setCopied] = useState(false);
  const name = String(server?.node_name || '').trim();
  if (!name) return null;
  const place = String(server?.location_name || '').trim();

  async function copyName() {
    try {
      await navigator.clipboard.writeText(name);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* the name is on screen to select */
    }
  }

  return html`
    <${SettingRow}
      id="node"
      title=${tt('serverNode.title')}
      hint=${html`${tt('serverNode.hint')} <a href="/status" onClick=${go('/status')}>${tt('serverNode.statusLink')}</a>`}
    >
      <div class="mcsh-set-sub-view">
        <div class="mcsh-set-sub-addr">
          <span class="mcsh-set-mono" translate="no">${name}</span>
          ${place && html`<span class="mcsh-muted">${place}</span>`}
          <button
            type="button"
            class="mcsh-set-icon-btn"
            title=${copied ? tt('subdomain.copied') : tt('serverNode.copy')}
            aria-label=${copied ? tt('subdomain.copied') : tt('serverNode.copy')}
            onClick=${copyName}
          >
            <${Icon} name=${copied ? 'check' : 'copy'} size=${14} />
          </button>
        </div>
      </div>
    <//>
  `;
}

/** The display name: what the server list and the navbar picker call it. */
export function DisplayNameRow({ uuid, server, onSaved }) {
  const tt = useT('server');
  const [name, setName] = useState(server?.name || '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setName(server?.name || '');
  }, [server?.name]);

  const nameProblem = serverNameProblem(name);
  const unchanged = normalizeServerName(name) === (server?.name || '');
  const showProblem = Boolean(nameProblem) && Boolean(name.trim());

  async function saveName(e) {
    e?.preventDefault?.();
    const next = normalizeServerName(name);
    if (!next || nameProblem || unchanged) return;
    setSaving(true);
    try {
      await api.patch(`portal/servers/${uuid}/settings`, { name: next });
      showToast(tt('listing.nameSaved'), 'ok');
      onSaved?.();
      // The navbar picker and /servers read the shared list; without this
      // they kept the old name until the next poll.
      refreshServices();
    } catch (error) {
      showToast(formatApiError(error) || tt('listing.failedSaveName'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return html`
    <${SettingRow}
      id="name"
      title=${html`<label for="mcsh-set-name">${tt('listing.displayName')}</label>`}
      hint=${showProblem
        ? tt(`nameRule.${nameProblem}`, { min: SERVER_NAME_MIN, max: SERVER_NAME_MAX })
        : tt('listing.displayNameHint')}
      hintTone=${showProblem ? 'is-bad' : ''}
    >
      <form class="mcsh-set-row" onSubmit=${saveName}>
        <input
          id="mcsh-set-name"
          class="mcsh-set-input"
          type="text"
          maxlength=${SERVER_NAME_MAX}
          value=${name}
          placeholder=${tt('listing.displayNamePlaceholder')}
          onInput=${(e) => setName(e.target.value)}
        />
        <button
          type="submit"
          class="mcsh-set-save"
          disabled=${saving || Boolean(nameProblem) || unchanged}
        >
          ${saving
            ? html`<${Icon} name="loader" size=${14} class="mcsh-spin-icon" />`
            : html`<${Icon} name="check" size=${14} />`}
          ${tt('listing.save')}
        </button>
      </form>
    <//>
  `;
}

/**
 * The address players type, and the free subdomain behind it.
 *
 * Shown once, with Copy and Change on it. A server with no subdomain yet
 * shows the primary port's raw ip:port (`fallbackAddress`, from the
 * allocations the page already loaded) so the row never says "—" about a
 * server players can reach, and offers the subdomain as the fix. Everyone sees
 * the address and the copy button; changing it is `settings.rename`, the key
 * the API asks for on /subdomain, so the owner and any subuser holding it.
 */
export function ServerAddressRow({ uuid, server, fallbackAddress = '', onSaved }) {
  const tt = useT('server');
  const hosted = hostedParts(server);
  const owner = allows(server, 'settings.rename');
  const [editing, setEditing] = useState(false);
  const [subValue, setSubValue] = useState(hosted.subdomain);
  const [subStatus, setSubStatus] = useState('idle');
  const [subError, setSubError] = useState('');
  const [subSaving, setSubSaving] = useState(false);
  // Counts the presses of Try again, so the check below runs once more.
  const [checkRun, setCheckRun] = useState(0);
  const [copied, setCopied] = useState(false);
  // A linked custom domain's CNAME points at the name being renamed; the
  // owner is warned before saving, with the target the record must move to.
  // The Custom domain view reads the same answer, so one read serves both.
  const customDomainPath = `portal/servers/${uuid}/custom-domain`;
  const { data: customDomain } = useResource(
    customDomainPath,
    () => api.get(customDomainPath)
      .then((data) => presentCustomDomain(data, hosted.fqdn))
      .catch(() => presentCustomDomain(null, hosted.fqdn)),
  );
  const debounce = useRef(null);

  useEffect(() => {
    if (!editing) return undefined;
    if (debounce.current) clearTimeout(debounce.current);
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
    debounce.current = setTimeout(() => {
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
      clearTimeout(debounce.current);
    };
  }, [subValue, editing, hosted.subdomain, checkRun]);

  async function copyAddress(text) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard can be denied */
    }
  }

  async function saveSubdomain(e) {
    e?.preventDefault?.();
    const value = normalizeSubdomainInput(subValue);
    if (subStatus !== 'available' || subSaving) return;
    setSubSaving(true);
    setSubError('');
    try {
      await api.patch(`portal/servers/${uuid}/subdomain`, { subdomain: value });
      setEditing(false);
      showToast(tt('subdomain.saved'), 'ok');
      onSaved?.();
    } catch (error) {
      setSubError(explainSaveError(tt, error));
    } finally {
      setSubSaving(false);
    }
  }

  function startEdit() {
    setSubValue(hosted.subdomain);
    setSubStatus(hosted.subdomain ? 'available' : 'idle');
    setSubError('');
    setEditing(true);
  }

  const fqdn = hosted.fqdn;
  const suffix = hosted.base_domain ? `.${hosted.base_domain}` : '';
  const shown = fqdn || fallbackAddress;
  // A rename needs a join address to rename. On a server without one the form
  // could only be refused, so Set Subdomain is left out and the hint says who
  // to ask.
  const noJoinAddress = hasNoJoinAddress(server);
  const rawNote = noJoinAddress
    ? tt('subdomain.noJoinAddressNote', { defaultValue: 'This is the shared node address, and it changes when the server moves. This server has no join address of its own. Contact support to ask for one.' })
    : tt('subdomain.rawAddressNote');
  // The raw node address is what players type until a subdomain exists;
  // say so under it, since the row otherwise looks finished.
  const hint = !fqdn && shown ? rawNote : tt('network.addressHint');

  return html`
    <${SettingRow}
      id="address"
      title=${tt('network.yourServerAddress')}
      badge=${html`<span class="mcsh-set-badge mcsh-set-badge--free">${t('customDomain.free')}</span>`}
      hint=${hint}
    >
      ${editing
        ? html`
            <form class="mcsh-set-sub-form" onSubmit=${saveSubdomain}>
              <div class="mcsh-set-sub-edit-row">
                <div class="mcsh-set-sub-field">
                  <input
                    id="mcsh-set-subdomain"
                    class="mcsh-set-input mcsh-set-mono"
                    type="text"
                    maxlength=${28}
                    value=${subValue}
                    placeholder=${tt('subdomain.placeholder')}
                    aria-label=${tt('network.subdomainTitle')}
                    autofocus
                    onInput=${(e) => setSubValue(normalizeSubdomainInput(e.target.value))}
                  />
                  <span class="mcsh-set-sub-status">
                    ${subStatus === 'checking' && html`<${Icon} name="loader" size=${14} class="mcsh-spin-icon" />`}
                    ${subStatus === 'available' && html`<${Icon} name="check" size=${14} />`}
                    ${subStatus === 'unavailable' && html`<${Icon} name="x" size=${14} />`}
                  </span>
                </div>
                <span class="mcsh-set-sub-suffix">${suffix}</span>
              </div>
              ${subError && html`
                <p class="mcsh-set-sub-err" role=${subStatus === 'error' ? 'alert' : null}>
                  ${subError}
                  ${subStatus === 'error' && html`${' '}<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => setCheckRun((n) => n + 1)}>${tt('common:actions.tryAgain', { defaultValue: 'Try again' })}</button>`}
                </p>
              `}
              ${customDomain?.linked && !isCurrentSubdomain(subValue, hosted.subdomain) && normalizeSubdomainInput(subValue) && html`
                <p class="mcsh-set-cd-warn">
                  ${tt('customDomain.renameWarnsCustomDomain', {
                    host: customDomain.hostname,
                    target: composeFqdn(subValue, hosted.base_domain) || hosted.fqdn,
                  })}
                </p>
              `}
              <div class="mcsh-set-sub-actions">
                <button
                  type="submit"
                  class="mcsh-set-sub-save"
                  disabled=${subStatus !== 'available' || subSaving}
                >
                  ${subSaving ? tt('subdomain.saving') : tt('subdomain.save')}
                </button>
                <button
                  type="button"
                  class="mcsh-set-sub-cancel"
                  disabled=${subSaving}
                  onClick=${() => setEditing(false)}
                >
                  ${tt('subdomain.cancel')}
                </button>
                <span class="mcsh-set-sub-hint">${tt('subdomain.lengthHint')}</span>
              </div>
            </form>
          `
        : html`
            <div class="mcsh-set-sub-view">
              <div class="mcsh-set-sub-addr">
                ${shown
                  ? html`
                      <span class="mcsh-set-mono">${shown}</span>
                      <button
                        type="button"
                        class="mcsh-set-icon-btn"
                        title=${copied ? tt('subdomain.copied') : tt('subdomain.copy')}
                        aria-label=${copied ? tt('subdomain.copied') : tt('subdomain.copy')}
                        onClick=${() => copyAddress(shown)}
                      >
                        <${Icon} name=${copied ? 'check' : 'copy'} size=${14} />
                      </button>
                    `
                  : html`<span class="mcsh-set-empty">${tt('subdomain.addressNotSet')}</span>`}
              </div>
              ${owner && (fqdn
                ? html`
                    <button type="button" class="mcsh-set-sub-edit" onClick=${startEdit}>
                      <${Icon} name="pencil" size=${14} />
                      ${tt('subdomain.change')}
                    </button>
                  `
                : !noJoinAddress && html`
                    <button type="button" class="mcsh-set-sub-set" onClick=${startEdit}>
                      ${tt('network.setSubdomain')}
                    </button>
                  `)}
            </div>
          `}
    <//>
  `;
}
