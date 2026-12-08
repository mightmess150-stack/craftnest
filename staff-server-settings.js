/**
 * Settings tab: the server's name, its join-address subdomain, world
 * optimization and the Minecraft server icon, one panel each with one
 * primary action; the identifiers the customer never needs; and at the
 * bottom the reinstall nobody should reach by accident, behind a typed
 * confirmation. How the server starts lives on the Startup tab.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import {
  FIT_MODES,
  SERVER_ICON_ACCEPT,
  ServerIconFileError,
  dataUriToFile,
  prepareIconFile,
} from '../lib/server-icon.js';
import { showToast } from './toast.js';
import {
  Button, Callout, CopyText, DangerRow, DangerZone, Facts, Field, Link, LoadError, Panel, PickField, TextInput, Toggle,
  bytes, describe, useStaffConfirm, when,
} from './staff-ui.js';
import { outageReason } from '../lib/staff-node-outage.js';

const html = htm.bind(h);

/**
 * The question a reinstall asks, wherever it is asked from (the header menu
 * and the danger zone below): the server's name typed back, because every
 * file goes.
 */
export function reinstallQuestion(server) {
  const name = server?.name || server?.hostname || 'this server';
  return {
    title: 'Reinstall this server?',
    body: html`
      <p>Every file on ${name} is wiped and the server software is installed again. Players on ${name} are disconnected, and it stays offline until the install finishes.</p>
      <p class="mcsh-muted mcsh-sm">Take a snapshot from the Snapshots tab first if anything on it matters.</p>
    `,
    confirmLabel: 'Wipe and reinstall',
    danger: true,
    icon: 'refresh-cw',
    phrase: server?.name || server?.hostname || undefined,
  };
}

const FIT_OPTIONS = [
  { value: 'cover', label: 'Fill: crop the edges' },
  { value: 'contain', label: 'Fit: transparent edges' },
  { value: 'stretch', label: 'Stretch to a square' },
].filter((opt) => FIT_MODES.includes(opt.value));

function iconFileError(err) {
  if (err instanceof ServerIconFileError) {
    if (err.code === 'too_large') return `That image is ${err.extra?.size ?? 'over 10'} MB. The limit is 10 MB.`;
    if (err.code === 'no_file') return 'Choose an image file first.';
    return 'The browser could not draw that SVG. Export it as a PNG and upload that.';
  }
  return describe(err);
}

/** What is on disk, in one line: what the game makes of it. */
const ICON_PROBLEMS = {
  not_png: 'it is not a PNG',
  wrong_size: 'it is not 64×64',
  unreadable: 'it is not a readable picture',
  too_large: 'it is far too large for an icon',
  is_directory: 'it is a folder',
};

function iconStatus(state) {
  if (!state.present) return 'No server-icon.png in the server root. The multiplayer list shows the default tile.';
  const size = state.width && state.height ? `${state.width}×${state.height}` : '';
  if (state.valid) return `${size} PNG, ${bytes(state.bytes)}. Minecraft shows it.`;
  const what = [String(state.format || 'Unknown').replace('JPEG', 'JPG'), size].filter(Boolean).join(' ');
  const why = (state.problems || []).map((code) => ICON_PROBLEMS[code]).filter(Boolean);
  return `${what}. Minecraft ignores it because ${why.length ? why.join(' and ') : 'it is not a 64×64 PNG'}.`;
}

/**
 * The customer's server icon, with the same conversion their Advanced
 * Settings row runs: any picture in, the 64×64 PNG the game accepts out.
 * There is no preview step on the staff API (every staff POST is audited),
 * so staff pick a fit, upload, and see the result.
 */
export function StaffServerIcon({ uuid, server, canWrite }) {
  const [state, setState] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [fit, setFit] = useState('cover');
  const [busy, setBusy] = useState('');
  const inputRef = useRef(null);
  const { confirm, modal: confirmModal } = useStaffConfirm();
  const serverName = server?.name || server?.hostname || 'the server';

  const load = async () => {
    try {
      setState(await staffApi.get(`staff/servers/${uuid}/server-icon`));
      setLoadError('');
    } catch (err) {
      setLoadError(`Could not read the server icon of ${serverName} · ${describe(err)}`);
    }
  };

  useEffect(() => { load(); }, [uuid]);

  if (state?.support?.supported === false) return null;

  const write = async (file, mode, kind, done) => {
    setBusy(kind);
    setError('');
    try {
      const prepared = await prepareIconFile(file);
      const form = new FormData();
      form.append('file', prepared, prepared.name || 'icon');
      form.append('fit', mode);
      const result = await staffApi.post(`staff/servers/${uuid}/server-icon`, form);
      setState((prev) => ({ ...(prev || {}), ...result }));
      showToast(done);
    } catch (err) {
      setError(iconFileError(err));
    } finally {
      setBusy('');
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const remove = async () => {
    const ok = await confirm({
      title: `Remove the server icon of ${serverName}?`,
      body: html`<p>server-icon.png is deleted from the server root. The multiplayer list shows the default tile after the next restart.</p>`,
      confirmLabel: 'Remove icon',
      danger: true,
      icon: 'trash',
    });
    if (!ok) return;
    setBusy('remove');
    setError('');
    try {
      await staffApi.delete(`staff/servers/${uuid}/server-icon`);
      setState((prev) => ({ ...(prev || {}), present: false, icon: null, valid: false, problems: [] }));
      showToast(`Server icon removed from ${serverName}. It goes after the next restart.`);
    } catch (err) {
      setError(`Could not remove the server icon of ${serverName} · ${describe(err)}`);
    } finally {
      setBusy('');
    }
  };

  const fixable = Boolean(canWrite && state?.present && !state.valid && state.icon && !(state.problems || []).includes('unreadable'));
  const upload = (e) => {
    const file = e.target.files?.[0];
    if (file) write(file, fit, 'save', `Server icon saved on ${serverName}. It shows after the next restart.`);
  };

  return html`
    <${Panel} icon="image" title="Server icon" subtitle="The 64×64 PNG Minecraft reads when the server starts"
      footer=${canWrite && state && html`
        ${state.present && html`<${Button} size="sm" variant="ghost" icon="trash" disabled=${Boolean(busy)} loading=${busy === 'remove'} onClick=${remove}>Remove icon<//>`}
        <${Button} size="sm" variant="accent" icon="upload" disabled=${Boolean(busy)} loading=${busy === 'save'} onClick=${() => inputRef.current?.click()}>Upload picture<//>
      `}>
      ${loadError
        ? html`<${LoadError} message=${loadError} onRetry=${load} />`
        : html`
          <div class="mcsh-staff-icon">
            <span class=${`mcsh-sicon-tile${state?.valid && state.icon ? '' : ' is-empty'}`}>
              ${state?.valid && state.icon
                ? html`<img src=${state.icon} width="64" height="64" alt=${`Server icon of ${serverName}`} />`
                : html`<span class="mcsh-sicon-empty" aria-hidden="true">?</span>`}
            </span>
            <div class="mcsh-staff-icon__copy">
              <span class="mcsh-sm">${state ? iconStatus(state) : 'Reading server-icon.png…'}</span>
              ${canWrite && html`
                <${PickField} id="st-icon-fit" label="A picture that is not square" size="sm" value=${fit} options=${FIT_OPTIONS}
                  disabled=${Boolean(busy)} onChange=${setFit} hint="Applies to the next upload. SVG, PNG, JPG, GIF and WebP up to 10 MB." />
              `}
            </div>
          </div>
        `}
      ${fixable && html`
        <${Callout} tone="warn" compact title="Minecraft ignores this file"
          actions=${html`<${Button} size="sm" variant="ghost" disabled=${Boolean(busy)} loading=${busy === 'fix'}
            onClick=${() => write(dataUriToFile(state.icon, 'server-icon-fix.png'), 'cover', 'fix', `Server icon of ${serverName} re-encoded as a 64×64 PNG`)}>Fix it<//>`}>
          Fix it re-encodes the file already there as the 64×64 PNG the game reads.
        <//>
      `}
      ${error && html`<${Callout} tone="danger" compact>${error}<//>`}
      ${canWrite && html`<input ref=${inputRef} type="file" accept=${SERVER_ICON_ACCEPT} hidden onChange=${upload} />`}
      ${confirmModal}
    <//>
  `;
}

export function StaffSettings({ uuid, server, canWrite = true, onChanged }) {
  const [name, setName] = useState(server?.name || server?.hostname || '');
  const [subdomain, setSubdomain] = useState(server?.subdomain || '');
  const [busy, setBusy] = useState('');
  const { confirm, modal: confirmModal } = useStaffConfirm();
  const serverName = server?.name || server?.hostname || 'the server';

  useEffect(() => {
    setName(server?.name || server?.hostname || '');
    setSubdomain(server?.subdomain || '');
  }, [server?.uuid, server?.name, server?.subdomain]);

  /** `failed` is the "Could not …" the error toast opens with; the API's reason follows it. */
  async function run(kind, fn, done, failed) {
    setBusy(kind);
    try {
      await fn();
      if (done) showToast(done);
      onChanged?.();
    } catch (err) {
      showToast(failed ? `${failed} · ${describe(err)}` : describe(err), 'error');
    } finally {
      setBusy('');
    }
  }

  const nameClean = name.trim();
  const nameDirty = Boolean(nameClean) && nameClean !== (server?.name || '');
  const rename = (e) => {
    e.preventDefault();
    if (!nameDirty) return;
    run('rename', () => staffApi.patch(`staff/servers/${uuid}/settings`, { name: nameClean }), `${serverName} renamed to ${nameClean}`, `Could not rename ${serverName}`);
  };

  const subClean = subdomain.trim().toLowerCase();
  const subValid = /^[a-z0-9-]{1,28}$/.test(subClean);
  const subDirty = Boolean(subClean) && subClean !== (server?.subdomain || '');
  const changeSubdomain = (e) => {
    e.preventDefault();
    if (!subDirty || !subValid) return;
    run('subdomain', () => staffApi.patch(`staff/servers/${uuid}/subdomain`, { subdomain: subClean }), `Join address of ${serverName} is now ${subClean}${server?.base_domain ? `.${server.base_domain}` : ''}`, `Could not change the join address of ${serverName}`);
  };

  // The detail carries a `world_optimization` block, the same one the customer
  // panel renders; `enabled` is what applies now, `forced` means the plan does
  // not let it be switched off (the API answers that with a 403).
  const worldOptState = server?.world_optimization || null;
  const worldOpt = worldOptState ? Boolean(worldOptState.enabled) : null;
  const worldOptForced = Boolean(worldOptState?.forced);
  const toggleWorldOpt = () => run('worldopt', () => staffApi.patch(`staff/servers/${uuid}/settings`, { world_optimization_enabled: !worldOpt }), worldOpt ? `World optimization off for ${serverName}` : `World optimization on for ${serverName}`, `Could not turn world optimization ${worldOpt ? 'off' : 'on'} for ${serverName}`);

  const reinstall = async () => {
    if (!(await confirm(reinstallQuestion(server)))) return;
    run('reinstall', () => staffApi.post(`staff/servers/${uuid}/reinstall`), `${serverName} is reinstalling`, `Could not reinstall ${serverName}`);
  };

  const worldOptLine = worldOptState
    ? [
      worldOptState.last_run_at && `Last run ${when(worldOptState.last_run_at)}${worldOptState.last_reclaimed_bytes ? `, ${Math.round(worldOptState.last_reclaimed_bytes / 1048576)} MB reclaimed` : ''}`,
      worldOptState.next_eligible_at && worldOpt && `next ${when(worldOptState.next_eligible_at)}`,
    ].filter(Boolean).join(' · ')
    : '';

  return html`
    <div class="mcsh-staff-grid mcsh-staff-grid--detail">
      <div class="mcsh-stack">
        <${Panel} icon="pencil" title="Name" subtitle="What the customer sees on their dashboard"
          footer=${canWrite && html`<${Button} type="submit" form="staff-rename" size="sm" variant="accent" icon="check" disabled=${!nameDirty} loading=${busy === 'rename'}>Rename server<//>`}>
          <form id="staff-rename" onSubmit=${rename}>
            <${Field} label="Server name" id="st-name">
              <${TextInput} value=${name} maxlength="191" disabled=${!canWrite || Boolean(busy)} onChange=${setName} />
            <//>
          </form>
        <//>

        ${(server?.subdomain || server?.join_address) && html`
          <${Panel} icon="globe" title="Join address" subtitle=${server.join_address ? `Players connect at ${server.join_address}` : 'The hosted subdomain players connect to'}
            footer=${canWrite && html`<${Button} type="submit" form="staff-subdomain" size="sm" variant="accent" icon="check" disabled=${!subDirty || !subValid} loading=${busy === 'subdomain'}>Change address<//>`}>
            <form id="staff-subdomain" onSubmit=${changeSubdomain}>
              <${Field} label="Subdomain" id="st-subdomain"
                hint=${subValid || !subClean ? `Lowercase letters, digits and dashes${server.base_domain ? `, before .${server.base_domain}` : ''}; the old address stops working for players.` : undefined}
                error=${subClean && !subValid ? 'Lowercase letters, digits and dashes only, up to 28' : undefined}>
                <${TextInput} value=${subdomain} mono maxlength="28" autocomplete="off" spellcheck="false" disabled=${!canWrite || Boolean(busy)} onChange=${setSubdomain} />
              <//>
            </form>
          <//>
        `}

        ${worldOpt != null && html`
          <${Panel} icon="leaf" title="World optimization" subtitle="Trims unused chunks to keep disk use down">
            <${Toggle}
              checked=${worldOpt}
              disabled=${!canWrite || worldOptForced || busy === 'worldopt'}
              onChange=${toggleWorldOpt}
              label=${worldOpt ? 'Optimizing this server\'s worlds' : 'Not optimizing'}
              description=${worldOptForced ? 'Always on with the free plan; only an admin override can turn it off.' : worldOptLine || 'Runs about once a week while the server is idle.'} />
          <//>
        `}

        <${StaffServerIcon} uuid=${uuid} server=${server} canWrite=${canWrite} />
      </div>

      <div class="mcsh-stack">
        <${Panel} icon="key" title="Identifiers" subtitle="For a ticket, a node log or the platform admin">
          <${Facts} cols=${1} items=${[
            { label: 'UUID', value: html`<code class="mcsh-staff-code">${uuid}</code>`, copy: uuid, title: uuid },
            server?.hostname && { label: 'Hostname', value: html`<${CopyText} value=${server.hostname} />`, title: server.hostname },
            server?.org_service_id && { label: 'Order', value: html`<${Link} href=${`/staff/orders/${server.org_service_id}`} class="mcsh-staff-link">#${server.org_service_id}<//>`, title: `Open order #${server.org_service_id}` },
            server?.platform_service_id && { label: 'Platform service', value: `#${server.platform_service_id}`, help: 'The platform\'s own ID for this service; what the platform admin asks for.' },
            server?.created_at && { label: 'Created', value: when(server.created_at) },
          ]} />
        <//>

        ${canWrite && html`
          <${DangerZone} description="Nothing here can be undone">
            <${DangerRow} title="Wipe and reinstall" description=${`Every file on ${serverName} is wiped, worlds included, and the server software is installed again. You type the server's name to confirm.`}>
              <${Button} size="sm" variant="danger" icon="refresh-cw" disabled=${Boolean(busy)} disabledReason=${outageReason(server) || undefined} loading=${busy === 'reinstall'} onClick=${reinstall}>Reinstall…<//>
            <//>
          <//>
        `}
      </div>
      ${confirmModal}
    </div>
  `;
}
