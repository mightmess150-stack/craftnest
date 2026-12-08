/**
 * Databases tab: what the server has, credentials on demand (in a dialog,
 * each line with its copy control), a password rotation, a retry for one
 * that failed to provision, and (admin) delete. "New database…" asks for the
 * optional name in a `StaffModal` and shows the credentials once it exists.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { hostPort } from '../lib/format.js';
import { showToast } from './toast.js';
import {
  Button, DataTable, Facts, Field, LoadError, Menu, Panel, RowSub, RowTitle, StaffModal, StatusPill, TextInput, bytes, describe, useLoad, useStaffConfirm,
} from './staff-ui.js';

const html = htm.bind(h);

function NewDatabaseDialog({ serverName, busy, onSubmit, onClose }) {
  const [suffix, setSuffix] = useState('');
  const clean = suffix.trim();
  const bad = clean.length > 0 && !/^[a-z0-9_]{1,48}$/i.test(clean);
  const submit = (e) => {
    e?.preventDefault();
    if (bad || busy) return;
    onSubmit(clean);
  };
  const footer = html`
    <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
    <${Button} type="submit" form="staff-new-database" variant="accent" icon="plus" disabled=${bad} loading=${busy}>Create database<//>
  `;
  return html`
    <${StaffModal} title="New database" subtitle=${`On ${serverName}; the customer sees it at once`} icon="database" size="sm" busy=${busy} onClose=${onClose} footer=${footer}>
      <form id="staff-new-database" class="mcsh-stack" onSubmit=${submit}>
        <${Field} label="Name" id="staff-new-database-name" optional
          hint=${bad ? undefined : 'Added after the server\'s prefix; empty for a generated name.'}
          error=${bad ? 'Letters, digits and underscores, up to 48' : undefined}>
          <${TextInput} value=${suffix} placeholder="plugins" mono autofocus maxlength="48" autocomplete="off" spellcheck="false" onChange=${setSuffix} />
        <//>
      </form>
    <//>
  `;
}

/** The connection details, each with a copy control; the password shows only while this is open. */
function CredentialsDialog({ row, creds, onClose }) {
  const host = creds.host || row.host;
  const port = creds.port || row.port;
  const items = [
    { label: 'Host', value: port ? hostPort(host, port) : host, mono: true, copy: true },
    { label: 'Database', value: creds.database || row.name, mono: true, copy: true },
    { label: 'Username', value: creds.username || row.username, mono: true, copy: true },
    { label: 'Password', value: creds.password || '••••••••', mono: true, copy: creds.password ? true : false },
    creds.jdbc && { label: 'JDBC URL', value: creds.jdbc, mono: true, copy: true },
    { label: 'Allowed from', value: creds.remote || row.remote || '%', mono: true },
  ];
  return html`
    <${StaffModal} title=${row.name} subtitle="Connection details" icon="key" size="sm" onClose=${onClose}
      footer=${html`<${Button} variant="accent" onClick=${onClose}>Close<//>`}>
      <${Facts} items=${items} cols=${1} layout="rows" truncate=${true} />
      ${creds.password && html`<p class="mcsh-quiet mcsh-xs mcsh-mt-sm">The password is not shown again; rotate it to get a new one.</p>`}
    <//>
  `;
}

export function StaffDatabases({ uuid, server, canWrite = true, canDestroy = false }) {
  const list = useLoad(() => staffApi.get(`staff/servers/${uuid}/databases`), [uuid]);
  const [busy, setBusy] = useState('');
  const [creating, setCreating] = useState(false);
  const [showing, setShowing] = useState(null); // { row, creds }
  const { confirm, modal: confirmModal } = useStaffConfirm();
  const serverName = server?.name || server?.hostname || 'the server';

  const rows = Array.isArray(list.data) ? list.data : list.data?.items || [];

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

  const create = async (suffix) => {
    const out = await run('create', () => staffApi.post(`staff/servers/${uuid}/databases`, suffix ? { name_suffix: suffix } : {}), (made) => (made?.name ? `Database ${made.name} created on ${serverName}` : `Database created on ${serverName}`), `Could not create a database on ${serverName}`);
    if (!out) return;
    setCreating(false);
    if (out.password) setShowing({ row: out, creds: out });
  };

  const credentials = async (row) => {
    const out = await run(`cred-${row.id}`, () => staffApi.get(`staff/servers/${uuid}/databases/${row.id}/credentials`), undefined, `Could not read the credentials of ${row.name}`);
    if (out) setShowing({ row, creds: out });
  };

  const rotate = async (row) => {
    const ok = await confirm({
      title: `Rotate the password for ${row.name}?`,
      body: html`<p>Anything the customer connected with the old password stops working until they update it. The new one shows once.</p>`,
      confirmLabel: 'Rotate password',
      icon: 'key',
    });
    if (!ok) return;
    const out = await run(`rotate-${row.id}`, () => staffApi.post(`staff/servers/${uuid}/databases/${row.id}/rotate-password`), `Password rotated for ${row.name}`, `Could not rotate the password for ${row.name}`);
    if (out) setShowing({ row, creds: out });
  };

  const retry = (row) => run(`retry-${row.id}`, () => staffApi.post(`staff/servers/${uuid}/databases/${row.id}/retry`), `Provisioning of ${row.name} queued again`, `Could not queue the provisioning of ${row.name} again`);

  const remove = async (row) => {
    const ok = await confirm({
      title: `Delete ${row.name} from ${serverName}?`,
      body: html`<p>Every table in it is gone for good. Take a snapshot first if the data matters.</p>`,
      confirmLabel: 'Delete database',
      danger: true,
      icon: 'trash',
    });
    if (!ok) return;
    run(`del-${row.id}`, () => staffApi.delete(`staff/servers/${uuid}/databases/${row.id}`), `${row.name} deleted from ${serverName}`, `Could not delete ${row.name} from ${serverName}`);
  };

  // Reading and fixing first, the delete after a separator.
  const rowMenu = (r) => [
    { label: 'Show credentials…', icon: 'eye', hint: 'The password shows once', onClick: () => credentials(r) },
    canWrite && r.status === 'failed' && { label: 'Retry provisioning', icon: 'rotate-cw', onClick: () => retry(r) },
    canWrite && { label: 'Rotate password…', icon: 'key', onClick: () => rotate(r) },
    canDestroy && { separator: true },
    canDestroy && { label: 'Delete database…', icon: 'trash', danger: true, onClick: () => remove(r) },
  ].filter(Boolean);

  const columns = [
    {
      key: 'name',
      label: 'Database',
      fill: true,
      render: (r) => html`
        <${RowTitle}>${r.name}<//>
        <${RowSub} mono>${[r.username, r.host_name, r.size_bytes != null && bytes(r.size_bytes)].filter(Boolean).join(' · ') || '—'}<//>
      `,
    },
    { key: 'status', label: 'Status', shrink: true, render: (r) => (r.status ? html`<${StatusPill} status=${r.status} />` : html`<${StatusPill} status="active" label="Ready" />`) },
    { key: 'host', label: 'Host', shrink: true, hide: true, render: (r) => html`<code class="mcsh-staff-code">${r.port ? hostPort(r.host, r.port) : r.host}</code>` },
    { key: 'remote', label: 'Allowed from', shrink: true, hideBelow: 'md', title: 'Which addresses may connect; % is MariaDB for any address', render: (r) => (!r.remote || r.remote === '%' ? html`<span class="mcsh-quiet" title="Any address (%)">Anywhere</span>` : html`<code class="mcsh-staff-code">${r.remote}</code>`) },
    {
      key: 'actions',
      label: '',
      shrink: true,
      interactive: true,
      render: (r) => html`<${Menu} items=${rowMenu(r)} ariaLabel=${`Actions for ${r.name}`} disabled=${Boolean(busy)} />`,
    },
  ];

  return html`
    <div class="mcsh-stack">
      <${Panel} icon="database" title="Databases" subtitle=${rows.length ? `${rows.length} on this server` : list.data ? 'None yet' : '\u00a0'} flush=${true}
        action=${canWrite && html`<${Button} size="sm" variant="accent" icon="plus" disabled=${Boolean(busy)} onClick=${() => setCreating(true)}>New database…<//>`}
      >
        ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
        ${!list.error && html`
          <${DataTable}
            loading=${list.loading}
            rows=${rows}
            emptyIcon="database"
            emptyTitle="No databases yet"
            emptyBody="The customer creates one from their panel when a plugin asks for it; staff can create one here."
            emptyAction=${canWrite && html`<${Button} size="sm" icon="plus" onClick=${() => setCreating(true)}>New database…<//>`}
            columns=${columns}
          />
        `}
      <//>
      ${creating && html`<${NewDatabaseDialog} serverName=${serverName} busy=${busy === 'create'} onSubmit=${create} onClose=${() => setCreating(false)} />`}
      ${showing && html`<${CredentialsDialog} row=${showing.row} creds=${showing.creds} onClose=${() => setShowing(null)} />`}
      ${confirmModal}
    </div>
  `;
}
