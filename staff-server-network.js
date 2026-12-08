/**
 * Network tab: the server's ports. Add one (any free port on the node, or one
 * picked from the node's free list) from a small dialog, release an extra,
 * make another allocation the primary, or publish a node-range port on the
 * game's default port of the customer's floating IP. Each asks first, naming
 * the port and the server.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { hostPort } from '../lib/format.js';
import { showToast } from './toast.js';
import {
  Button, CopyText, DataTable, Field, LoadError, Menu, Panel, PickField, RowSub, StaffModal, StatusPill, TextInput, describe, useLoad, useStaffConfirm,
} from './staff-ui.js';

const html = htm.bind(h);

const PORT_MIN = 1024;
const PORT_MAX = 65535;
/** How many of the node's free ports the picker offers. */
const FREE_PORTS = 50;

/** What the two publishable ports are for, so the picker reads as a choice and not two numbers. */
const DEFAULT_PORT_NAMES = { 25565: 'Java default', 19132: 'Bedrock default' };
export const defaultPortLabel = (port) => `${port}${DEFAULT_PORT_NAMES[port] ? ` · ${DEFAULT_PORT_NAMES[port]}` : ''}`;

/** The picker's options: any free port, then the node's free list in order; a port already typed stays choosable. */
export function freePortOptions(ports, current) {
  const list = (Array.isArray(ports) ? ports : []).map((p) => Number(p)).filter((p) => Number.isInteger(p));
  const options = [{ value: '', label: 'Any free port · the lowest the node has' }, ...list.map((p) => ({ value: String(p), label: String(p) }))];
  if (current && !options.some((o) => o.value === String(current))) options.push({ value: String(current), label: String(current) });
  return options;
}

/**
 * The node's free ports come from `allocations/available-ports`; the picker
 * offers the first fifty. When the node cannot be asked the dialog falls back
 * to a number field, so a port can still be added by hand.
 */
function AddPortDialog({ uuid, serverName, publishIp, busy, onSubmit, onClose }) {
  const [port, setPort] = useState('');
  const free = useLoad(() => staffApi.get(`staff/servers/${uuid}/allocations/available-ports?limit=${FREE_PORTS}`), [uuid]);
  const ports = free.data?.ports;
  const picker = Boolean(free.loading || Array.isArray(ports));
  const wanted = port.trim() ? Number(port) : null;
  const bad = wanted != null && (!Number.isInteger(wanted) || wanted < PORT_MIN || wanted > PORT_MAX);
  const submit = (e) => {
    e?.preventDefault();
    if (bad || busy) return;
    onSubmit(wanted);
  };
  const footer = html`
    <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
    <${Button} type="submit" form="staff-add-port" variant="accent" icon="plus" disabled=${bad} loading=${busy}>Add port<//>
  `;
  return html`
    <${StaffModal} title="Add a port" subtitle=${`On ${serverName}${publishIp ? `, published on ${publishIp}` : ''}`} icon="network" size="sm" busy=${busy} onClose=${onClose} footer=${footer}>
      <form id="staff-add-port" class="mcsh-stack" onSubmit=${submit}>
        ${picker
          ? html`
            <${PickField} id="staff-add-port-pick" label="Port" value=${port} options=${freePortOptions(ports, wanted)} onChange=${setPort} disabled=${free.loading || busy}
              hint=${free.loading ? 'Reading the node\'s free ports…' : ports?.length ? `The first ${ports.length} free ports on the node; any free port takes the lowest.` : 'The node has no free port to offer; any free port lets it choose.'} />
          `
          : html`
            <${Field} label="Port" id="staff-add-port-input" optional
              hint=${bad ? undefined : `The node's free list could not be read${free.error ? ` (${free.error})` : ''}; leave it empty for any free port, or type one from ${PORT_MIN} to ${PORT_MAX}.`}
              error=${bad ? `A port is a whole number from ${PORT_MIN} to ${PORT_MAX}` : undefined}>
              <${TextInput} type="number" min=${PORT_MIN} max=${PORT_MAX} value=${port} placeholder="Any free port" mono autofocus onChange=${setPort} />
            <//>
          `}
      </form>
    <//>
  `;
}

/**
 * Publish one of the server's node-range ports on the game's default port of
 * the customer's floating IP, so players type `203.0.113.10` and reach the
 * Dynmap or voice port there. Clearing the overlay makes the row answer on its
 * node port again. What the process binds changes, so a running server is
 * restarted; the confirm says so.
 */
function PublishPortDialog({ row, serverName, publishIp, floatPorts, taken, busy, onSubmit, onClose }) {
  const [port, setPort] = useState(row.publish_port ? String(row.publish_port) : '');
  const chosen = port ? Number(port) : null;
  const changed = (chosen || null) !== (row.publish_port || null);
  const clash = chosen && taken[chosen] && taken[chosen] !== row.id ? taken[chosen] : null;
  const options = [
    { value: '', label: `Not published · stays on port ${row.port}` },
    ...(floatPorts || []).map((p) => ({ value: String(p), label: defaultPortLabel(p), hint: taken[p] && taken[p] !== row.id ? `Taken by port ${taken[p]}` : undefined })),
  ];
  const submit = (e) => {
    e?.preventDefault();
    if (!changed || clash || busy) return;
    onSubmit(chosen);
  };
  const footer = html`
    <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
    <${Button} type="submit" form="staff-publish-port" variant="accent" icon="globe" disabled=${!changed || Boolean(clash)} loading=${busy}>${chosen ? `Publish on ${chosen}` : row.publish_port ? 'Stop publishing' : 'Publish'}<//>
  `;
  return html`
    <${StaffModal} title=${`Publish port ${row.port}`} subtitle=${`On ${serverName} · ${publishIp}`} icon="globe" size="sm" busy=${busy} onClose=${onClose} footer=${footer}>
      <form id="staff-publish-port" class="mcsh-stack" onSubmit=${submit}>
        <${PickField} id="staff-publish-port-pick" label="Publish on" value=${port} options=${options} onChange=${setPort} disabled=${busy}
          error=${clash ? `Port ${clash} of this server already publishes on ${chosen}; clear that one first.` : undefined}
          hint=${clash ? undefined : chosen
            ? `Players reach this port at ${hostPort(publishIp, chosen)} instead of ${hostPort(publishIp, row.port)}; ${serverName} is restarted to bind it if it is running.`
            : row.publish_port
              ? `Port ${row.port} answers on ${hostPort(publishIp, row.port)} again; ${serverName} is restarted if it is running.`
              : 'Only the game\'s default ports can be published on the customer\'s own address.'} />
      </form>
    <//>
  `;
}

export function StaffNetwork({ uuid, server, canWrite = true }) {
  const list = useLoad(() => staffApi.get(`staff/servers/${uuid}/allocations`), [uuid]);
  const [busy, setBusy] = useState('');
  const [adding, setAdding] = useState(false);
  const [publishing, setPublishing] = useState(null); // the allocation row whose default-port overlay is being set
  const { confirm, modal: confirmModal } = useStaffConfirm();
  const serverName = server?.name || server?.hostname || 'the server';

  const items = list.data?.items || [];
  const limit = list.data?.allocation_limit;
  // Only node ports the customer chose count against the limit: the float's
  // own rows, a platform-managed port and one the software needs are exempt.
  // `limit_exempt` is the API's word; older payloads carry only the other two.
  const used = list.data?.allocation_used ?? items.filter((r) => !r.limit_exempt && !r.managed && !r.dedicated).length;
  const full = limit != null && used >= limit;
  const publishIp = list.data?.publish_ip || null;
  const floatPorts = Array.isArray(list.data?.float_publish_ports) && list.data.float_publish_ports.length ? list.data.float_publish_ports : [25565, 19132];
  // Which of the server's rows already publishes on each default port.
  const taken = Object.fromEntries(items.filter((r) => r.publish_port).map((r) => [Number(r.publish_port), r.id]));
  // The API publishes a node-range port on the float only: a row on the float
  // itself already answers there, and a platform-managed port is routed as allocated.
  const publishable = (r) => Boolean(publishIp) && !r.dedicated && !r.managed;

  /** `failed` is the "Could not …" the error toast opens with; the API's reason follows it. */
  async function run(kind, fn, done, failed) {
    setBusy(kind);
    try {
      const out = await fn();
      if (done) showToast(typeof done === 'function' ? done(out) : done);
      list.reload();
      return out;
    } catch (err) {
      showToast(failed ? `${failed} · ${describe(err)}` : describe(err), 'error');
      return undefined;
    } finally {
      setBusy('');
    }
  }

  const add = (wanted) => run(
    'add',
    () => staffApi.post(`staff/servers/${uuid}/allocations`, wanted ? { port: wanted } : {}),
    (out) => {
      const said = out?.port || wanted ? `Port ${out?.port || wanted} added to ${serverName}` : `Port added to ${serverName}`;
      // On a bridge-network node Docker publishes ports when it creates the container, at each start.
      return out?.restart_required ? `${said} · it opens when the server next restarts` : said;
    },
    wanted ? `Could not add port ${wanted} to ${serverName}` : `Could not add a port to ${serverName}`,
  ).then((out) => { if (out) setAdding(false); });

  const released = (row) => (out) => {
    const said = `Port ${row.port} released from ${serverName}`;
    if (out?.restart === 'scheduled' || out?.restart === 'pending') return `${said} · restarting to close it`;
    if (out?.restart && out.restart !== 'not_needed') return `${said} · it closes at the next start`;
    return said;
  };

  // A running server on a bridge-network node keeps the port until it restarts: the API answers 409
  // `restart_required`, and only a second, explicit consent sends `restart=true`.
  const needsRestart = (err) => err?.status === 409 && err?.detail?.error === 'restart_required';

  const release = async (row) => {
    const ok = await confirm({
      title: `Release port ${row.port} from ${serverName}?`,
      body: html`<p>Anything the customer bound to it stops being reachable at once. The port goes back to the node's pool.</p>`,
      confirmLabel: 'Release port',
      danger: true,
      icon: 'trash',
    });
    if (!ok) return;
    setBusy(`del-${row.id}`);
    let out;
    try {
      out = await staffApi.delete(`staff/servers/${uuid}/allocations/${row.id}`);
    } catch (err) {
      setBusy('');
      if (needsRestart(err)) {
        releaseAndRestart(row);
        return;
      }
      showToast(`Could not release port ${row.port} from ${serverName} · ${describe(err)}`, 'error');
      return;
    }
    setBusy('');
    showToast(released(row)(out));
    list.reload();
  };

  const releaseAndRestart = async (row) => {
    const ok = await confirm({
      title: `Release port ${row.port} and restart ${serverName}?`,
      body: html`<p>${serverName} is running and keeps port ${row.port} until it restarts. Releasing it restarts the server, which disconnects everyone playing.</p>`,
      confirmLabel: 'Release and restart',
      danger: true,
      icon: 'rotate-cw',
    });
    if (!ok) return;
    run(`del-${row.id}`, () => staffApi.delete(`staff/servers/${uuid}/allocations/${row.id}?restart=true`), released(row), `Could not release port ${row.port} from ${serverName}`);
  };

  const primary = async (row) => {
    const ok = await confirm({
      title: `Make ${row.port} the primary port?`,
      body: html`<p>Players reach ${serverName} on the primary port; the current one becomes an extra. The server picks it up on its next start.</p>`,
      confirmLabel: 'Make primary',
      icon: 'star',
    });
    if (!ok) return;
    run(`primary-${row.id}`, () => staffApi.post(`staff/servers/${uuid}/allocations/${row.id}/primary`), `Port ${row.port} is now primary on ${serverName}`, `Could not make port ${row.port} primary on ${serverName}`);
  };

  // The dialog is the confirmation: it names the port, the address and the restart.
  const publish = (row, port) => run(
    `publish-${row.id}`,
    () => staffApi.post(`staff/servers/${uuid}/allocations/${row.id}/publish-port`, { port }),
    (out) => {
      const restart = out?.publish?.requires_restart || (out?.publish?.restart && out.publish.restart !== 'not_needed');
      const said = port ? `Port ${row.port} of ${serverName} publishes on ${hostPort(publishIp, port)}` : `Port ${row.port} of ${serverName} answers on its node port again`;
      return restart ? `${said} · restarting to bind it` : said;
    },
    port ? `Could not publish port ${row.port} of ${serverName}` : `Could not stop publishing port ${row.port} of ${serverName}`,
  ).then((out) => { if (out) setPublishing(null); });

  // Actions on the port first, the one that takes it away after a separator; a primary row that cannot be published has nothing to offer.
  // A platform-managed port (Geyser's) is never a join address and the API refuses to release it while its feature is on;
  // a port the software needs (a query or RCON listener) can be released but is not a join address either.
  const rowMenu = (r) => [
    publishable(r) && { label: 'Publish…', icon: 'globe', hint: r.publish_port ? `Now on ${hostPort(publishIp, r.publish_port)}` : `On ${publishIp}`, onClick: () => setPublishing(r) },
    !r.is_primary && !r.managed && r.purpose !== 'software' && { label: 'Make primary…', icon: 'star', hint: 'Players connect here', onClick: () => primary(r) },
    !r.is_primary && !r.managed && { separator: true },
    !r.is_primary && !r.managed && { label: 'Release port…', icon: 'trash', danger: true, onClick: () => release(r) },
  ].filter(Boolean);

  // "3 of 5 ports" when every row is a node port; with a float or a managed port the rows outnumber what counts.
  const subtitle = list.data
    ? `${used === items.length ? `${used}${limit != null ? ` of ${limit}` : ''} ports` : `${items.length} ports${limit != null ? ` · ${used} of ${limit} node ports` : ''}`}${publishIp ? ` · published on ${publishIp}` : ''}`
    : '\u00a0';

  const columns = [
    {
      key: 'endpoint',
      label: 'Address',
      shrink: true,
      render: (r) => html`
        ${(r.endpoint || (r.ip && r.port != null))
          ? html`<${CopyText} value=${r.endpoint || hostPort(r.ip, r.port)} label="Copy address" />`
          : html`<span class="mcsh-quiet">—</span>`}
        ${(r.label || r.purpose || r.managed || r.publish_port) && html`<${RowSub}>${[r.label || String(r.purpose || '').replace(/-/g, ' '), r.managed && 'managed by the platform', r.publish_port && `published on ${r.publish_port}`].filter(Boolean).join(' · ')}<//>`}
      `,
    },
    { key: 'role', label: 'Role', shrink: true, render: (r) => (r.is_primary ? html`<${StatusPill} status="active" label="Primary" title="Players connect here" />` : html`<${StatusPill} status="extra" label="Extra" />`) },
    { key: 'port', label: 'Port', shrink: true, align: 'num', render: (r) => html`<strong>${r.port}</strong>` },
    { key: 'notes', label: 'Notes', fill: true, render: (r) => (r.notes ? html`<span class="mcsh-quiet" title=${r.notes}>${r.notes}</span>` : html`<span class="mcsh-quiet">—</span>`) },
    canWrite && {
      key: 'actions',
      label: '',
      shrink: true,
      interactive: true,
      render: (r) => (rowMenu(r).length ? html`<${Menu} items=${rowMenu(r)} ariaLabel=${`Actions for port ${r.port}`} disabled=${Boolean(busy)} />` : ''),
    },
  ];

  return html`
    <div class="mcsh-stack">
      <${Panel} icon="network" title="Ports" subtitle=${subtitle} flush=${true}
        action=${canWrite && html`<${Button} size="sm" variant="accent" icon="plus" disabled=${full || Boolean(busy)} title=${full ? `Every one of the ${limit} node ports allowed is in use` : undefined} onClick=${() => setAdding(true)}>Add port…<//>`}
      >
        ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
        ${!list.error && html`
          <${DataTable}
            loading=${list.loading}
            rows=${items}
            emptyIcon="network"
            emptyTitle="No ports yet"
            emptyBody="The server cannot be reached until it has a primary port."
            emptyAction=${canWrite && html`<${Button} size="sm" icon="plus" onClick=${() => setAdding(true)}>Add port…<//>`}
            columns=${columns}
          />
        `}
      <//>
      ${adding && html`<${AddPortDialog} uuid=${uuid} serverName=${serverName} publishIp=${publishIp} busy=${busy === 'add'} onSubmit=${add} onClose=${() => setAdding(false)} />`}
      ${publishing && html`<${PublishPortDialog} row=${publishing} serverName=${serverName} publishIp=${publishIp} floatPorts=${floatPorts} taken=${taken} busy=${busy === `publish-${publishing.id}`} onSubmit=${(port) => publish(publishing, port)} onClose=${() => setPublishing(null)} />`}
      ${confirmModal}
    </div>
  `;
}
