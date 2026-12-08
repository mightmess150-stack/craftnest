/**
 * Software tab: what the server runs, what is installed on it, and the two
 * things staff do about it. They can change the server software, which is a
 * reinstall in all but name: a dialog picks the target and, for a wipe, asks
 * for the server's name as the customer's dialog does. They can also cancel
 * or retry an install job that is stuck, and turn Bedrock crossplay on or off
 * and choose where Geyser takes its builds from.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from './toast.js';
import {
  Button, Callout, ChoiceCard, DataTable, Inline, StaffGate, StaffWait, Facts, Field, LoadError, Menu, Panel, PickField, RowSub, RowTitle, StaffModal, StatusPill, TextInput, ago, bytes, describe, useLoad, useStaffConfirm, when,
} from './staff-ui.js';

const html = htm.bind(h);

function ChangeSoftwareDialog({ uuid, server, current, onDone, onClose }) {
  const catalog = useLoad(() => staffApi.get(`staff/servers/${uuid}/software/catalog`), [uuid]);
  const [key, setKey] = useState('');
  const [version, setVersion] = useState('');
  const [runtime, setRuntime] = useState('');
  const [mode, setMode] = useState('keep');
  const [confirmName, setConfirmName] = useState('');
  const [busy, setBusy] = useState(false);
  const versions = useLoad(() => (key ? staffApi.get(`staff/servers/${uuid}/software/catalog/${encodeURIComponent(key)}/versions`) : Promise.resolve(null)), [uuid, key]);

  const items = Array.isArray(catalog.data) ? catalog.data : catalog.data?.items || catalog.data?.software || [];
  useEffect(() => {
    if (!key && items.length) setKey((items.find((i) => i.is_current) || items[0]).key);
  }, [items.length]);
  useEffect(() => {
    const d = versions.data?.defaults;
    if (d) { setVersion(d.software_version || ''); setRuntime(d.runtime_template_slug || ''); }
  }, [versions.data]);

  const serverName = server?.name || server?.hostname || '';
  const wipe = mode === 'wipe';
  // Case does not count, here or at the API: `yorokobi` names `Yorokobi`.
  const named = confirmName.trim().toLowerCase() === serverName.trim().toLowerCase();
  const ready = key && version && (!wipe || named);
  const target = items.find((i) => i.key === key);
  const sameAsNow = target?.is_current && version === (current?.installed_software?.version || current?.game_version);

  const submit = async (e) => {
    e?.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    try {
      await staffApi.post(`staff/servers/${uuid}/software/change`, {
        target_key: key,
        version,
        runtime_template_slug: runtime || null,
        mode,
        confirm_server_name: wipe ? confirmName.trim() : undefined,
      });
      showToast(wipe ? `Wipe and install of ${target?.name || key} ${version} on ${serverName} queued` : `Change of ${serverName} to ${target?.name || key} ${version} queued`);
      onDone?.();
    } catch (err) {
      showToast(`Could not change the software of ${serverName} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const runtimes = versions.data?.runtimes || [];
  const footer = html`
    <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
    <${Button} type="submit" form="staff-change-software" variant=${wipe ? 'danger' : 'accent'} icon="package" disabled=${!ready} loading=${busy}>${wipe ? 'Wipe and install' : 'Change software'}<//>
  `;

  return html`
    <${StaffModal} title="Change the server software" subtitle=${`Players on ${serverName} are disconnected while the new software installs`} icon="package" tone=${wipe ? 'danger' : undefined} busy=${busy} onClose=${onClose} footer=${footer}>
      <form id="staff-change-software" class="mcsh-stack" onSubmit=${submit}>
        ${catalog.error && html`<${LoadError} message=${catalog.error} onRetry=${catalog.reload} />`}
        <div class="mcsh-staff-grid mcsh-staff-grid--pair">
          <${PickField} id="sw-key" label="Software" value=${key} disabled=${busy || catalog.loading}
            options=${items.map((i) => ({ value: i.key, label: `${i.name}${i.is_current ? ' (current)' : ''}`, hint: i.group }))}
            onChange=${(v) => { setKey(v); setVersion(''); }} />
          <${PickField} id="sw-version" label="Version" value=${version} disabled=${busy || versions.loading || !key}
            options=${(versions.data?.versions || []).map((v) => ({ value: v.version_id || v.name, label: `${v.name || v.version_id}${v.supported === false ? ' (unsupported)' : ''}` }))}
            onChange=${setVersion}
            hint=${sameAsNow ? 'The version it runs now; the install runs again all the same.' : undefined} />
          ${runtimes.length > 0 && html`
            <${PickField} id="sw-runtime" label="Java runtime" value=${runtime} disabled=${busy}
              options=${runtimes.map((r) => ({ value: r.slug, label: r.name }))} onChange=${setRuntime}
              hint="The catalog's default for that version is preselected." />
          `}
        </div>
        <div class="mcsh-staff-field">
          <span class="mcsh-label mcsh-staff-field__label">Files</span>
          <div class="mcsh-staff-choices" role="radiogroup" aria-label="What happens to the files">
            <${ChoiceCard} on=${mode === 'keep'} disabled=${busy} icon="shield" title="Keep the world and files"
              body="Only the server software and its runtime change. Plugins or mods built for the old software may not load." onPick=${() => setMode('keep')} />
            <${ChoiceCard} on=${wipe} disabled=${busy} icon="trash" tone="danger" title="Wipe everything first"
              body="Every file goes, worlds included, before the fresh install. Take a snapshot first if anything matters." onPick=${() => setMode('wipe')} />
          </div>
        </div>
        ${wipe && html`
          <${Field} label="Type the server name to confirm the wipe" id="sw-confirm" hint=${named ? undefined : `Exactly “${serverName}”; case does not matter.`}>
            <${TextInput} maxlength="191" value=${confirmName} placeholder=${serverName} mono autocomplete="off" spellcheck="false" onChange=${setConfirmName} />
          <//>
        `}
        <p class="mcsh-quiet mcsh-xs">Stops ${serverName || 'the server'}, installs ${target?.name || 'the software'} ${version || ''} and starts it again. The customer sees the change in their panel.</p>
      </form>
    <//>
  `;
}

const cap = (s) => String(s || '').replace(/^\w/, (m) => m.toUpperCase());

/** Whether the software has Geyser builds to choose between. Fabric and NeoForge take the release made for their Minecraft version only. */
const geyserBuildsOffered = (bridge) => !Array.isArray(bridge.geyser_channels) || bridge.geyser_channels.includes('development');

export function StaffSoftware({ uuid, server, canWrite = true }) {
  const context = useLoad(() => staffApi.get(`staff/servers/${uuid}/software/context`).catch(() => null), [uuid]);
  const installed = useLoad(() => staffApi.get(`staff/servers/${uuid}/software`).catch(() => []), [uuid]);
  const installs = useLoad(() => staffApi.get(`staff/servers/${uuid}/software/installs`).catch(() => []), [uuid]);
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState('');
  const [refusal, setRefusal] = useState(null);
  const refusalRef = useRef(null);
  useEffect(() => { if (refusal) refusalRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, [refusal]);
  const { confirm, modal: confirmModal } = useStaffConfirm();

  const c = context.data || {};
  const mods = Array.isArray(installed.data) ? installed.data : installed.data?.items || [];
  const jobs = (Array.isArray(installs.data) ? installs.data : installs.data?.items || []).filter((j) => ['queued', 'running', 'failed', 'cancelled'].includes(String(j.status)));
  const serverName = server?.name || server?.hostname || 'the server';

  /** `failed` is the "Could not …" the error toast opens with; the API's reason follows it. */
  async function run(kind, fn, done, failed) {
    setBusy(kind);
    try {
      await fn();
      if (done) showToast(done);
      installs.reload();
      context.reload();
    } catch (err) {
      showToast(failed ? `${failed} · ${describe(err)}` : describe(err), 'error');
    } finally {
      setBusy('');
    }
  }

  const jobName = (j) => j.display_name || j.identifier || 'the job';
  const jobMenu = (j) => [
    ['queued', 'running'].includes(String(j.status)) && { label: 'Cancel install', icon: 'x', onClick: () => run(`cancel-${j.uuid}`, () => staffApi.post(`staff/servers/${uuid}/software/installs/${j.uuid}/cancel`), `Install of ${jobName(j)} canceled`, `Could not cancel the install of ${jobName(j)}`) },
    ['failed', 'cancelled'].includes(String(j.status)) && { label: 'Retry install', icon: 'rotate-cw', onClick: () => run(`retry-${j.uuid}`, () => staffApi.post(`staff/servers/${uuid}/software/installs/${j.uuid}/retry`), `Install of ${jobName(j)} queued again`, `Could not retry the install of ${jobName(j)}`) },
  ].filter(Boolean);

  const bridge = c.bedrock_bridge;

  /** The API's reason for a refusal shows in a `Callout`, where a toast would be gone before it is read. */
  async function changeBridge(kind, ask, call, done, failed) {
    if (!(await confirm(ask))) return;
    setRefusal(null);
    setBusy(kind);
    try {
      await call();
      showToast(done, 'success');
      context.reload();
    } catch (err) {
      setRefusal({ title: failed, message: describe(err) });
    } finally {
      setBusy('');
    }
  }

  const bridgeOn = (on) => changeBridge(
    'bridge',
    on
      ? {
        title: `Turn on Bedrock crossplay on ${serverName}?`,
        body: html`<p>Installs Geyser and Floodgate on ${serverName} and gives Geyser a port of its own. The server loads them at its next start. The customer sees the change in their panel.</p>`,
        confirmLabel: 'Turn on crossplay',
        icon: 'globe',
      }
      : {
        title: `Turn off Bedrock crossplay on ${serverName}?`,
        body: html`<p>Deletes Geyser, Floodgate and the settings in their folders from ${serverName}, and returns Geyser's port. Bedrock players cannot join any more. Restart the server to stop running Geyser.</p>`,
        confirmLabel: 'Turn off crossplay',
        danger: true,
        icon: 'x-circle',
      },
    () => staffApi.post(`staff/servers/${uuid}/software/bedrock`, { enabled: on }),
    `Bedrock crossplay turned ${on ? 'on' : 'off'} on ${serverName}`,
    `Could not turn ${on ? 'on' : 'off'} Bedrock crossplay on ${serverName}`,
  );

  const geyserBuilds = (channel) => changeBridge(
    'channel',
    {
      title: channel === 'development' ? `Use Geyser development builds on ${serverName}?` : `Use Geyser releases on ${serverName}?`,
      body: channel === 'development'
        ? html`<p>Installs the newest development build of Geyser from GeyserMC's GitHub now, and updates it from there at every start. Development builds support a new Minecraft version before a release does and have had less testing. Floodgate stays on its release. Restart the server to load it.</p>`
        : html`<p>Installs GeyserMC's newest release of Geyser now, and updates it from there at every start. Restart the server to load it.</p>`,
      confirmLabel: channel === 'development' ? 'Use development builds' : 'Use releases',
      icon: 'refresh-cw',
    },
    () => staffApi.put(`staff/servers/${uuid}/software/bedrock/channel`, { channel }),
    channel === 'development' ? `${serverName} now uses Geyser development builds` : `${serverName} now uses Geyser releases`,
    `Could not change the Geyser builds on ${serverName}`,
  );

  const bridgeMenu = canWrite && bridge?.supported ? [
    bridge.enabled
      ? { label: 'Turn off crossplay…', icon: 'x-circle', danger: true, onClick: () => bridgeOn(false) }
      : { label: 'Turn on crossplay…', icon: 'globe', onClick: () => bridgeOn(true) },
    bridge.enabled && geyserBuildsOffered(bridge) && (bridge.geyser_channel === 'development'
      ? { label: 'Use Geyser releases…', icon: 'refresh-cw', hint: 'Now on development builds', onClick: () => geyserBuilds('release') }
      : { label: 'Use Geyser development builds…', icon: 'refresh-cw', hint: 'Now on releases', onClick: () => geyserBuilds('development') }),
  ].filter(Boolean) : [];

  const health = c.needs_software_change
    ? html`<${StatusPill} status="pending" label="Needs a software change" title="The files on disk do not match what the server is meant to run" />`
    : c.startup_mismatch
      ? html`<${StatusPill} status="pending" label="Startup mismatch" title="The startup command does not match the installed software" />`
      : html`<${StatusPill} status="active" label="Consistent" />`;

  const geyser = bridge?.geyser_channel === 'development' && bridge?.geyser_build
    ? `Geyser ${bridge.geyser_version || ''} #${bridge.geyser_build} (development build)`
    : `Geyser ${bridge?.geyser_version || ''}`;

  const bridgeText = bridge?.enabled ? `On · ${geyser}${bridge.join?.port ? ` on port ${bridge.join.port}` : ''}`.trim() : 'Off';
  const bridgeValue = bridgeMenu.length
    ? html`<${Inline}><span>${bridgeText}</span><${Menu} label="Change" icon="globe" variant="outline" items=${bridgeMenu} disabled=${context.loading || Boolean(busy)} /><//>`
    : bridgeText;

  const via = c.via_plugins;
  const viaInstalled = [
    via?.viaversion_version && `ViaVersion ${via.viaversion_version}`,
    via?.viabackwards_version && `ViaBackwards ${via.viabackwards_version}`,
  ].filter(Boolean).join(', ');
  const viaValue = !via?.enabled
    ? 'Off, turned off by the customer'
    : via.state === 'own_copy'
      ? `The customer's own copy: ${(via.own_copies || []).join(', ')}`
      : via.state === 'failed'
        ? `Failed: ${via.last_error || 'the last start could not install them'}`
        : viaInstalled ? `On · ${viaInstalled}` : 'On · installs at the next start';

  return html`
    <div class="mcsh-stack">
      <${StaffGate} ready=${!context.loading && !installed.loading && !installs.loading} wait=${html`<${StaffWait} rows=${4} toolbar=${false} />`}>
      <${Panel} icon="package" title="Server software" subtitle=${c.specialization_name ? `${c.specialization_name} ${c.game_version || ''}`.trim() : context.loading ? '' : 'Not detected'}
        action=${canWrite && html`<${Button} size="sm" icon="refresh-cw" disabled=${context.loading || Boolean(busy)} onClick=${() => setChanging(true)}>Change software…<//>`}
      >
        ${context.error && html`<${LoadError} message=${context.error} onRetry=${context.reload} />`}
        ${refusal && html`
          <div ref=${refusalRef}>
            <${Callout} tone="danger" title=${refusal.title} actions=${html`<${Button} size="sm" variant="ghost" onClick=${() => setRefusal(null)}>Dismiss<//>`}>${refusal.message}<//>
          </div>
        `}
        <${Facts} cols=${3} items=${[
          { label: 'Software', value: c.installed_software?.name || c.specialization_name || '—' },
          { label: 'Version', value: c.installed_software?.version || c.game_version || '—' },
          { label: 'Edition', value: cap(c.edition) || '—' },
          { label: 'Loader', value: c.loader ? `${c.loader}${c.loader_family && c.loader_family !== c.loader ? ` (${c.loader_family})` : ''}` : '—' },
          { label: 'Runtime', value: c.runtime_template_name || (c.runtime_java ? `Java ${c.runtime_java}` : '—') },
          { label: 'Health', value: context.data ? health : '—' },
          c.jar_filename && { label: 'Jar', value: c.jar_filename, mono: true },
          bridge?.supported && { label: 'Bedrock crossplay', value: bridgeValue, help: 'Lets Bedrock players join a Java server through Geyser and Floodgate. A development build is the newest build of GeyserMC’s GitHub, which the customer or a staff member chose. Turning it on installs both plugins, and turning it off deletes them.' },
          via?.supported && { label: 'Cross-version play', value: viaValue, help: 'ViaVersion and ViaBackwards, which let players on newer and older Minecraft versions join. Every plugin server has them unless the customer turns them off under Advanced settings, and each start updates them. While the customer keeps a copy of their own in plugins, the platform leaves both alone.' },
          c.safe_mode?.supported && { label: 'Safe mode', value: c.safe_mode.active ? 'Active' : c.safe_mode.armed ? 'Armed for the next start' : 'Off', help: `Starts the server with ${c.safe_mode.flag || 'its safe-mode flag'} so a broken plugin cannot keep it down.` },
        ]} />
      <//>

      ${jobs.length > 0 && html`
        <${Panel} icon="activity" title="Install jobs" subtitle="Queued, running or failed" flush=${true}>
          <${DataTable}
            rows=${jobs}
            rowKey=${(j) => j.uuid || j.id}
            emptyTitle="No jobs"
            columns=${[
              { key: 'what', label: 'Job', fill: true, render: (j) => html`<${RowTitle}>${j.display_name || j.identifier || j.kind || 'install'}<//><${RowSub}>${[j.stage, j.detail].filter(Boolean).join(' · ') || String(j.kind || '').replace(/_/g, ' ')}<//>` },
              { key: 'status', label: 'Status', shrink: true, render: (j) => html`<${StatusPill} status=${j.status} />` },
              { key: 'progress', label: 'Progress', shrink: true, align: 'num', hideBelow: 'md', render: (j) => (j.progress != null ? `${j.progress}%` : html`<span class="mcsh-quiet">—</span>`) },
              { key: 'when', label: 'Started', shrink: true, hideBelow: 'md', render: (j) => html`<span title=${when(j.created_at)}>${ago(j.created_at)}</span>` },
              canWrite && {
                key: 'actions',
                label: '',
                shrink: true,
                interactive: true,
                render: (j) => (jobMenu(j).length ? html`<${Menu} items=${jobMenu(j)} ariaLabel=${`Actions for ${jobName(j)}`} disabled=${Boolean(busy)} />` : ''),
              },
            ]}
          />
        <//>
      `}

      <${Panel} icon="layers" title="Installed" subtitle=${mods.length ? `${mods.length} from the marketplace` : 'Nothing from the marketplace'} flush=${true}>
        ${installed.error && html`<${LoadError} message=${installed.error} onRetry=${installed.reload} />`}
        ${!installed.error && html`
          <${DataTable}
            loading=${installed.loading}
            rows=${mods}
            rowKey=${(m) => m.uuid || m.id}
            emptyIcon="layers"
            emptyTitle="No marketplace installs yet"
            emptyBody="Plugins and mods the customer uploaded by hand show under Files."
            columns=${[
              { key: 'name', label: 'Name', fill: true, render: (m) => html`<${RowTitle}>${m.display_name || m.identifier}<//><${RowSub} title=${m.install_path || undefined}>${[m.source_name || m.adapter_type, m.version_name || m.current_version].filter(Boolean).join(' · ') || '—'}<//>` },
              { key: 'kind', label: 'Kind', shrink: true, render: (m) => html`<${StatusPill} status=${m.kind} dot=${false} />` },
              { key: 'size', label: 'Size', shrink: true, align: 'num', hideBelow: 'md', render: (m) => (m.size_bytes ? bytes(m.size_bytes) : html`<span class="mcsh-quiet">—</span>`) },
              { key: 'installed', label: 'Installed', shrink: true, hideBelow: 'md', render: (m) => html`<span title=${when(m.installed_at)}>${ago(m.installed_at)}</span>` },
            ]}
          />
        `}
      <//>
      <//>
      ${confirmModal}
      ${changing && html`<${ChangeSoftwareDialog} uuid=${uuid} server=${server} current=${c} onDone=${() => { setChanging(false); installs.reload(); context.reload(); }} onClose=${() => setChanging(false)} />`}
    </div>
  `;
}
