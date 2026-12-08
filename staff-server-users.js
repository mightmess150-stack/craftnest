/**
 * Users tab: who the owner has let onto the server, with what permissions.
 * Staff trim a grant in a dialog or remove one; adding people stays with the
 * owner (the staff routes have no invite), so the panel says so instead of
 * offering a button that cannot work.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from './toast.js';
import {
  Avatar, Button, Checkbox, CustomerLink, DataTable, LoadError, Menu, Panel, StaffModal, StatusPill, ago, describe, useLoad, useStaffConfirm, when,
} from './staff-ui.js';

const html = htm.bind(h);

function groupOf(perm) {
  return String(perm).split('.')[0];
}

/** The API's group names in the console's words: an `allocation` is a port on screen. */
const GROUP_WORDS = { allocation: 'port' };
const groupWord = (group) => GROUP_WORDS[group] || group;
const sentence = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const permLabel = (p) => sentence(p.split('.').slice(1).join('.').replace(/-/g, ' ')).replace(/\bsftp\b/i, 'SFTP');

const whoIs = (r) => r.email || r.username || `#${r.id}`;

/** The grant's permissions as checkboxes grouped by area, saved in one PUT. */
function PermissionsDialog({ uuid, row, vocabulary, serverName, onClose, onSaved }) {
  const [chosen, setChosen] = useState(() => new Set(row.permissions || []));
  const [busy, setBusy] = useState(false);
  const groups = {};
  for (const p of vocabulary) (groups[groupOf(p)] ||= []).push(p);
  const before = new Set(row.permissions || []);
  const dirty = chosen.size !== before.size || Array.from(chosen).some((p) => !before.has(p));

  const toggle = (p, on) => setChosen((prev) => {
    const next = new Set(prev);
    if (on) next.add(p); else next.delete(p);
    return next;
  });
  const setGroup = (perms, on) => setChosen((prev) => {
    const next = new Set(prev);
    for (const p of perms) { if (on) next.add(p); else next.delete(p); }
    return next;
  });

  const save = async (e) => {
    e?.preventDefault();
    if (!chosen.size) { showToast('Pick at least one permission, or remove the access instead', 'error'); return; }
    setBusy(true);
    try {
      await staffApi.put(`staff/servers/${uuid}/users/${row.id}`, { permissions: Array.from(chosen) });
      showToast(`Permissions of ${whoIs(row)} on ${serverName} updated`);
      onSaved?.();
      onClose?.();
    } catch (err) {
      showToast(`Could not save the permissions of ${whoIs(row)} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const footer = html`
    <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
    <${Button} type="submit" form="staff-permissions" variant="accent" icon="check" disabled=${!dirty || !chosen.size} loading=${busy}>Save permissions<//>
  `;

  return html`
    <${StaffModal} title=${`Permissions of ${whoIs(row)}`} subtitle=${`${chosen.size} of ${vocabulary.length} on ${serverName}`} icon="sliders" busy=${busy} onClose=${onClose} footer=${footer}>
      <form id="staff-permissions" class="mcsh-staff-perms__groups" onSubmit=${save}>
        ${Object.entries(groups).map(([group, perms]) => {
          const onCount = perms.filter((p) => chosen.has(p)).length;
          return html`
            <fieldset key=${group} class="mcsh-staff-perms__group">
              <legend>${sentence(groupWord(group))}</legend>
              <${Checkbox} class="mcsh-staff-perms__item" checked=${onCount === perms.length} indeterminate=${onCount > 0 && onCount < perms.length} disabled=${busy}
                onChange=${(on) => setGroup(perms, on)} label=${html`<em>every ${groupWord(group)} permission</em>`} />
              ${perms.map((p) => html`
                <${Checkbox} key=${p} class="mcsh-staff-perms__item" checked=${chosen.has(p)} disabled=${busy} onChange=${(on) => toggle(p, on)}
                  label=${permLabel(p)} />
              `)}
            </fieldset>
          `;
        })}
      </form>
    <//>
  `;
}

export function StaffUsers({ uuid, server, canWrite = true }) {
  const list = useLoad(() => staffApi.get(`staff/servers/${uuid}/users`), [uuid]);
  const vocab = useLoad(() => staffApi.get(`staff/servers/${uuid}/permissions`).catch(() => []), [uuid]);
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState('');
  const { confirm, modal: confirmModal } = useStaffConfirm();
  const serverName = server?.name || server?.hostname || 'the server';

  const rows = Array.isArray(list.data) ? list.data : list.data?.items || [];
  const vocabulary = Array.isArray(vocab.data) ? vocab.data : [];

  const remove = async (row) => {
    const pending = row.status === 'pending';
    const ok = await confirm({
      title: pending ? `Withdraw the invitation for ${whoIs(row)}?` : `Remove ${whoIs(row)} from ${serverName}?`,
      body: html`<p>${pending ? 'The link in their email stops working.' : 'They lose access at once.'} The owner can invite them again.</p>`,
      confirmLabel: pending ? 'Withdraw invitation' : 'Remove access',
      danger: true,
      icon: 'user-x',
    });
    if (!ok) return;
    setBusy(`del-${row.id}`);
    try {
      await staffApi.delete(`staff/servers/${uuid}/users/${row.id}`);
      showToast(pending ? `Invitation for ${whoIs(row)} withdrawn` : `${whoIs(row)} removed from ${serverName}`);
      list.reload();
    } catch (err) {
      showToast(`${pending ? `Could not withdraw the invitation for ${whoIs(row)}` : `Could not remove ${whoIs(row)} from ${serverName}`} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  // The grant first, the removal after a separator; an invitation has only its withdrawal.
  const rowMenu = (r) => [
    r.status !== 'pending' && { label: 'Permissions…', icon: 'sliders', hint: (r.permissions || []).includes('*') ? 'Everything' : `${(r.permissions || []).length} of ${vocabulary.length || '—'}`, onClick: () => setEditing(r) },
    r.status !== 'pending' && { separator: true },
    r.status === 'pending'
      ? { label: 'Withdraw invitation…', icon: 'user-x', danger: true, onClick: () => remove(r) }
      : { label: 'Remove access…', icon: 'user-x', danger: true, onClick: () => remove(r) },
  ].filter(Boolean);

  const columns = [
    {
      key: 'who',
      label: 'Person',
      fill: true,
      render: (r) => (r.org_customer_id
        ? html`<${CustomerLink} id=${r.org_customer_id} email=${r.email || r.username} />`
        : html`
          <span class="mcsh-staff-who mcsh-staff-who--static">
            <${Avatar} text=${r.email || r.username || '?'} size=${30} tone="muted" />
            <span class="mcsh-staff-who__text">
              <span class="mcsh-staff-who__name">${whoIs(r)}</span>
              ${r.username && r.email && html`<span class="mcsh-staff-who__mail">${r.username}</span>`}
            </span>
          </span>`),
    },
    { key: 'role', label: 'Access', shrink: true, render: (r) => (r.is_owner ? html`<${StatusPill} status="owner" label="Owner" />` : html`<${StatusPill} status=${r.status || 'active'} label=${r.status === 'pending' ? 'Invited' : undefined} title=${r.status === 'pending' && r.expires_at ? `Invitation expires ${when(r.expires_at)}` : undefined} />`) },
    { key: 'perms', label: 'Permissions', shrink: true, align: 'num', hideBelow: 'md', render: (r) => (r.is_owner || (r.permissions || []).includes('*') ? html`<span class="mcsh-quiet">everything</span>` : html`<span class="mcsh-quiet" title=${(r.permissions || []).join(', ')}>${(r.permissions || []).length} of ${vocabulary.length || '—'}</span>`) },
    { key: 'since', label: 'Since', shrink: true, hideBelow: 'lg', render: (r) => (r.created_at ? html`<span title=${when(r.created_at)}>${ago(r.created_at)}</span>` : html`<span class="mcsh-quiet">—</span>`) },
    canWrite && {
      key: 'actions',
      label: '',
      shrink: true,
      interactive: true,
      render: (r) => (r.is_owner ? '' : html`<${Menu} items=${rowMenu(r)} ariaLabel=${`Actions for ${whoIs(r)}`} disabled=${Boolean(busy)} />`),
    },
  ];

  return html`
    <div class="mcsh-stack">
      <${Panel} icon="users" title="Access" subtitle=${rows.length ? `${rows.length} ${rows.length === 1 ? 'person has' : 'people have'} access besides the owner · inviting stays with the owner` : 'Only the owner · inviting stays with the owner'} flush=${true}>
        ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
        ${!list.error && html`
          <${DataTable}
            loading=${list.loading}
            rows=${rows}
            emptyIcon="users"
            emptyTitle="Nobody else has access yet"
            emptyBody="The owner invites people from their own panel; staff can only change or remove someone's permissions."
            columns=${columns}
          />
        `}
      <//>
      ${editing && html`<${PermissionsDialog} uuid=${uuid} row=${editing} vocabulary=${vocabulary} serverName=${serverName} onClose=${() => setEditing(null)} onSaved=${list.reload} />`}
      ${confirmModal}
    </div>
  `;
}
