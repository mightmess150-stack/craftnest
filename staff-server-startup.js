/**
 * Startup tab: the Java runtime, the startup command and the environment
 * variables, edited directly.
 *
 * The Software tab changes Java by changing the software, which reinstalls.
 * This tab covers the other case: the same software with a different runtime
 * or an added JVM flag, the kind of change an operator used to make in the
 * old panel.
 * Admin only for writes, and the API asks for a step-up; support sees what
 * applies and where it comes from, and changes the variables the owner may
 * change (every one but the platform's own, the Java settings' and safe
 * mode's) through the narrower route. Nothing here restarts the server:
 * the change applies on the next start, and the callout says so with the
 * button for it.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { can, useMe } from '../lib/staff-view.js';
import { showToast } from './toast.js';
import { SkeletonRows } from './skeleton.js';
import {
  Button, Callout, Checkbox, Facts, Field, IconButton, LoadError, Panel, PickField, TextArea, TextInput, describe, useLoad, useStaffConfirm,
} from './staff-ui.js';

const html = htm.bind(h);

const NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;

function rowsFrom(variables) {
  return Object.entries(variables || {}).sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => ({ name, value: value ?? '', original: true }));
}

/** What the PATCH body should carry, given the form against the loaded state; null when nothing changed. */
export function startupPatch(form, loaded) {
  const patch = {};
  if (form.runtime && form.runtime !== loaded.runtime?.slug) patch.runtime_template_slug = form.runtime;
  if (form.useDefault) {
    if (loaded.startup_command) patch.reset_startup_command = true;
  } else if (form.command.trim() && form.command.trim() !== (loaded.startup_command || '')) {
    patch.startup_command = form.command.trim();
  }
  const before = loaded.variables || {};
  const variables = {};
  const present = new Set();
  for (const row of form.vars) {
    const name = row.name.trim();
    if (!name) continue;
    present.add(name);
    if (!(name in before) || String(before[name] ?? '') !== String(row.value ?? '')) variables[name] = String(row.value ?? '');
  }
  const remove = Object.keys(before).filter((name) => !present.has(name));
  if (Object.keys(variables).length) patch.variables = variables;
  if (remove.length) patch.remove_variables = remove;
  return Object.keys(patch).length ? patch : null;
}

/** Support's form: the variables the owner may change, through the narrower route; it sends only what changed. */
function AllowlistedVariables({ uuid, server, serverName, canWrite, busy, setBusy, onChanged }) {
  const [vars, setVars] = useState(() => ({ ...(server?.variables || {}) }));
  useEffect(() => { setVars({ ...(server?.variables || {}) }); }, [server?.uuid, JSON.stringify(server?.variables || {})]);
  const varKeys = Object.keys(vars);
  const dirty = varKeys.some((k) => String(vars[k] ?? '') !== String(server?.variables?.[k] ?? ''));

  const save = async (e) => {
    e.preventDefault();
    if (!dirty || busy) return;
    setBusy('vars');
    try {
      const changed = Object.fromEntries(varKeys.filter((k) => String(vars[k] ?? '') !== String(server?.variables?.[k] ?? '')).map((k) => [k, String(vars[k] ?? '')]));
      await staffApi.patch(`staff/servers/${uuid}/startup-variables`, { variables: changed });
      showToast(`Startup variables of ${serverName} saved; they apply on the next restart`);
      onChanged?.();
    } catch (err) {
      showToast(`Could not save the startup variables of ${serverName} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  return html`
    <${Panel} icon="sliders" title="Startup variables" subtitle="What the owner can change; the platform's own, Java and safe mode keep their settings"
      footer=${canWrite && html`<${Button} type="submit" form="staff-startup-vars" size="sm" variant="accent" icon="save" disabled=${!dirty} loading=${busy === 'vars'}>Save variables<//>`}>
      <form id="staff-startup-vars" class="mcsh-staff-vars" onSubmit=${save}>
        ${varKeys.map((k) => html`
          <${Field} key=${k} label=${html`<code>${k}</code>`} id=${`sv-${k}`}>
            <${TextInput} size="sm" mono maxlength="2000" value=${vars[k] ?? ''} disabled=${!canWrite || Boolean(busy)} onChange=${(v) => setVars((prev) => ({ ...prev, [k]: v }))} />
          <//>
        `)}
      </form>
    <//>
  `;
}

export function StaffStartup({ uuid, server, canWrite = true, onChanged }) {
  const me = useMe();
  const startup = useLoad(() => staffApi.get(`staff/servers/${uuid}/startup`), [uuid]);
  // Seeded from what the cache already holds, so the form is drawn in full on the first frame.
  const seed = startup.data;
  const [runtime, setRuntime] = useState(() => seed?.runtime?.slug || '');
  const [command, setCommand] = useState(() => (seed ? seed.startup_command || seed.default_startup_command || '' : ''));
  const [useDefault, setUseDefault] = useState(() => (seed ? !seed.startup_command : true));
  const [vars, setVars] = useState(() => (seed ? rowsFrom(seed.variables) : []));
  const [busy, setBusy] = useState('');
  const { confirm, modal: confirmModal } = useStaffConfirm();
  const isAdmin = canWrite && can(me, 'admin');
  const s = startup.data;
  const serverName = server?.name || server?.hostname || 'the server';

  useEffect(() => {
    if (!s) return;
    setRuntime(s.runtime?.slug || '');
    setCommand(s.startup_command || s.default_startup_command || '');
    setUseDefault(!s.startup_command);
    setVars(rowsFrom(s.variables));
  }, [s?.uuid, s?.runtime?.slug, s?.startup_command, s?.default_startup_command, JSON.stringify(s?.variables || {})]);

  const patch = s ? startupPatch({ runtime, command, useDefault, vars }, s) : null;
  const badName = vars.find((v) => v.name.trim() && !NAME_RE.test(v.name.trim()));
  const duplicate = vars.find((v, i) => v.name.trim() && vars.findIndex((w) => w.name.trim() === v.name.trim()) !== i);
  const runtimeChanged = Boolean(patch?.runtime_template_slug);
  const chosenRuntime = (s?.runtimes || []).find((r) => r.slug === runtime);

  const save = async (e) => {
    e.preventDefault();
    if (!patch || badName || duplicate || busy) return;
    if (runtimeChanged) {
      const ok = await confirm({
        title: `Move ${serverName} to ${chosenRuntime?.name || runtime}?`,
        body: html`<p>${serverName} runs on <code>${chosenRuntime?.docker_image || runtime}</code> from its next start. Server software that needs the old Java will not start until it is changed back; check the version under Software first.</p>`,
        confirmLabel: 'Change runtime',
        icon: 'cpu',
      });
      if (!ok) return;
    }
    setBusy('save');
    try {
      await staffApi.patch(`staff/servers/${uuid}/startup`, patch);
      showToast(`Startup of ${serverName} saved; it applies on the next restart`);
      startup.reload();
      onChanged?.();
    } catch (err) {
      showToast(`Could not save the startup of ${serverName} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const restart = async () => {
    const ok = await confirm({
      title: `Restart ${serverName}?`,
      body: html`<p>Players on ${serverName} are disconnected. The saved startup applies as it comes back.</p>`,
      confirmLabel: 'Restart server',
      icon: 'rotate-cw',
    });
    if (!ok) return;
    setBusy('restart');
    try {
      await staffApi.post(`staff/servers/${uuid}/power`, { signal: 'restart' });
      showToast(`${serverName} restarted`);
    } catch (err) {
      showToast(`Could not restart ${serverName} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const setVar = (index, key, value) => setVars((prev) => prev.map((row, i) => (i === index ? { ...row, [key]: value } : row)));
  const removeVar = (index) => setVars((prev) => prev.filter((_, i) => i !== index));
  const addVar = () => setVars((prev) => [...prev, { name: '', value: '', original: false }]);

  const facts = s ? [
    { label: 'Runtime', value: s.runtime?.name || s.runtime?.slug || '—' },
    { label: 'Image', value: s.effective_docker_image || '—', mono: true, copy: Boolean(s.effective_docker_image) },
    { label: 'Command', value: html`<code class="mcsh-staff-code mcsh-staff-code--wrap">${s.effective_startup_command || '—'}</code>`, copy: s.effective_startup_command || false },
    { label: 'Command source', value: s.startup_command ? 'Set on this server' : `The ${s.default_startup_source || 'recipe'} default` },
  ] : [];

  const varKeys = Object.keys(server?.variables || {});
  const varError = badName
    ? `Names are uppercase letters, digits and underscores: ${badName.name}`
    : duplicate ? `${duplicate.name.trim()} is listed twice` : undefined;

  return html`
    <div class="mcsh-stack">
      <${Callout} tone="info" icon="rotate-cw" title="Changes apply on the next restart" compact=${true}
        actions=${canWrite && html`<${Button} size="sm" icon="rotate-cw" disabled=${Boolean(busy)} loading=${busy === 'restart'} onClick=${restart}>Restart server…<//>`}>
        Saving here does not restart ${serverName}; it keeps its current runtime, command and variables until it starts again.
      <//>

      ${startup.error && html`<${LoadError} message=${startup.error} onRetry=${startup.reload} />`}

      ${!s && !startup.error && html`<${Panel} icon="terminal" title="Startup"><${SkeletonRows} rows=${4} height="2.25rem" panel=${false} /><//>`}

      ${s && !isAdmin && html`
        <${Panel} icon="terminal" title="Startup" subtitle="How the server starts; changing the runtime or the command needs an admin">
          <${Facts} cols=${1} layout="rows" items=${facts} />
        <//>
      `}

      ${s && isAdmin && html`
        <${Panel} icon="terminal" title="Startup" subtitle="The runtime, command and variables the server starts with"
          footer=${html`
            <span class="mcsh-quiet mcsh-xs">${patch ? `Unsaved changes; ${serverName} keeps its current startup until you save and restart.` : 'Nothing changed.'}</span>
            <${Button} type="submit" form="staff-startup" size="sm" variant="accent" icon="save" disabled=${!patch || Boolean(varError)} loading=${busy === 'save'}>Save startup<//>
          `}>
          <form id="staff-startup" class="mcsh-stack" onSubmit=${save}>
            ${(s.runtimes || []).length > 0 && html`
              <${PickField} id="su-runtime" label=${s.runtime?.family === 'java' ? 'Java runtime' : 'Runtime'} value=${runtime} disabled=${Boolean(busy)}
                options=${s.runtimes.map((r) => ({ value: r.slug, label: `${r.name}${r.is_current ? ' (current)' : ''}` }))}
                onChange=${setRuntime}
                hint=${runtimeChanged ? `The image becomes ${chosenRuntime?.docker_image || runtime}` : `Image ${s.effective_docker_image || '—'}`} />
            `}
            <${Field} label="Startup command" id="su-command"
              hint=${html`Placeholders such as <code>{{SERVER_MEMORY}}</code> and <code>{{SERVER_JARFILE}}</code> expand from the variables below when the server starts.`}>
              <${TextArea} rows=${3} mono maxlength="4000" value=${useDefault ? (s.default_startup_command || '') : command} disabled=${useDefault || Boolean(busy)} onChange=${setCommand} />
            <//>
            <${Checkbox} checked=${useDefault} disabled=${Boolean(busy)}
              onChange=${(on) => { setUseDefault(on); if (on) setCommand(s.default_startup_command || ''); }}
              label=${`Use the ${s.default_startup_source || 'recipe'} default`}
              description=${s.startup_command ? 'Checking this drops the command set on this server.' : 'What the server runs now.'} />
            <${Field} label="Variables" id="su-vars" error=${varError}
              hint=${vars.length === 0 ? 'No variables set on this server.' : 'Names are uppercase; a value may be empty.'}>
              <div id="su-vars" class="mcsh-staff-vars mcsh-staff-vars--rows">
                ${vars.map((row, i) => html`
                  <div key=${i} class="mcsh-staff-var-row">
                    <${TextInput} size="sm" mono maxlength="191" value=${row.name} placeholder="NAME" disabled=${row.original || Boolean(busy)} onChange=${(v) => setVar(i, 'name', v.toUpperCase())} aria-label="Variable name" autocomplete="off" spellcheck="false" />
                    <${TextInput} size="sm" mono maxlength="2000" value=${row.value} placeholder="value" disabled=${Boolean(busy)} onChange=${(v) => setVar(i, 'value', v)} aria-label=${`Value of ${row.name || 'the variable'}`} autocomplete="off" spellcheck="false" />
                    <${IconButton} icon="x" label=${`Remove ${row.name || 'the variable'}`} disabled=${Boolean(busy)} onClick=${() => removeVar(i)} />
                  </div>
                `)}
                <div>
                  <${Button} size="sm" icon="plus" disabled=${Boolean(busy)} onClick=${addVar}>Add variable<//>
                </div>
              </div>
            <//>
          </form>
        <//>
      `}

      ${s && !isAdmin && varKeys.length > 0 && html`
        <${AllowlistedVariables} uuid=${uuid} server=${server} serverName=${serverName} canWrite=${canWrite} busy=${busy} setBusy=${setBusy} onChanged=${onChanged} />
      `}
      ${confirmModal}
    </div>
  `;
}
