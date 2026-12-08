/**
 * Subusers tab: who else can open this server, and with which keys.
 *
 * Layout matches the live panel: header + Add, empty state with Add Your
 * First, then cards (avatar tone, username, access pill, first eight chips,
 * edit / delete). The modal is the live wide sheet: identity, three presets,
 * searchable grouped checklist, selected count, Cancel / Add.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useMemo, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { OverlayClose, leavingClass, useOverlay } from '../components/presence.js';
import { Portal } from '../components/portal.js';
import { Field, useConfirm } from '../components/ui.js';
import { useResource } from '../lib/panel-resource.js';
import { showToast } from '../components/toast.js';
import { go } from '../lib/nav.js';
import {
  PERMISSION_GROUPS,
  accessLevel,
  groupPartial,
  groupSelected,
  isPendingInvite,
  levelLabel,
  normalizeCatalog,
  presetPermissions,
  toggleGroup,
  toggleList,
} from '../lib/subusers.js';

const html = htm.bind(h);

const AVATAR = {
  full: 'mcsh-su-avatar--full',
  read: 'mcsh-su-avatar--read',
  basic: 'mcsh-su-avatar--basic',
  custom: 'mcsh-su-avatar--custom',
};

const NO_ROWS = [];

const LEVEL = {
  full: 'mcsh-su-level--full',
  read: 'mcsh-su-level--read',
  basic: 'mcsh-su-level--basic',
  custom: 'mcsh-su-level--custom',
};

const PRESET_ICON = {
  full: 'mcsh-su-preset-icon--full',
  read: 'mcsh-su-preset-icon--read',
  basic: 'mcsh-su-preset-icon--basic',
};

function selectedCountLabel(tt, count) {
  return tt('subusers.permissionsSelected', { count });
}

function SubuserCard({ row, catalog, tt, pt, onEdit, onDelete, owner, busy, mine }) {
  const pending = isPendingInvite(row);
  const perms = Array.isArray(row.permissions) ? row.permissions : [];
  const level = accessLevel(perms, catalog);
  const extra = Math.max(0, perms.length - 8);
  return html`
    <article class="mcsh-su-card">
      <div class="mcsh-su-card-main">
        <div class=${`mcsh-su-avatar ${AVATAR[level]}`}>
          <${Icon} name="users" size=${22} />
        </div>
        <div class="mcsh-su-id">
          <div class="mcsh-su-name-row">
            ${/* The address is the owner's to see. The API already withholds
                 it from a fellow subuser; the card does not fall back to it
                 for one either. */ ''}
            <h3 class="mcsh-su-name">${row.username || (owner ? row.email : '') || ''}${mine ? ` (${tt('subusers.you')})` : ''}</h3>
            <span class=${`mcsh-su-level ${LEVEL[pending ? 'custom' : level]}`}>${pending ? tt('subusers.pending') : levelLabel(level, tt)}</span>
          </div>
          <p class="mcsh-su-perms-label">${tt('subusers.permissions')} (${perms.length})</p>
          <div class="mcsh-su-chips">
            ${perms.slice(0, 8).map(
              (perm) => html`
                <span
                  class=${perm === 'settings.reinstall' ? 'mcsh-su-chip mcsh-su-chip--warn' : 'mcsh-su-chip'}
                >
                  ${perm === 'settings.reinstall' && html`<${Icon} name="alert-triangle" size=${12} />`}
                  ${pt(perm)}
                </span>
              `,
            )}
            ${extra > 0
              && html`<span class="mcsh-su-chip mcsh-su-chip--more">${tt('subusers.morePermissions', { count: extra })}</span>`}
          </div>
        </div>
      </div>
      ${owner && html`
      <div class="mcsh-su-actions">
        ${!pending && html`
        <button type="button" class="mcsh-su-icon-btn" onClick=${() => onEdit(row)} title=${tt('subusers.update')}>
          <${Icon} name="pencil" size=${16} />
        </button>
        `}
        <button
          type="button"
          class="mcsh-su-icon-btn mcsh-su-icon-btn--danger"
          disabled=${busy}
          onClick=${() => onDelete(row)}
          title=${pending ? tt('subusers.cancelInvite') : tt('subusers.update')}
        >
          <${Icon} name="trash" size=${16} />
        </button>
      </div>
      `}
    </article>
  `;
}

function PermissionModal({
  mode,
  identity,
  onIdentity,
  selected,
  setSelected,
  catalog,
  error,
  busy,
  username,
  tt,
  pt,
  onClose,
  onSubmit,
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(() => new Set(PERMISSION_GROUPS.map((group) => group.name)));

  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return PERMISSION_GROUPS.map((group) => {
      const permissions = group.permissions.filter((perm) => {
        if (!catalog.includes(perm)) return false;
        if (!needle) return true;
        return pt(perm).toLowerCase().includes(needle) || perm.toLowerCase().includes(needle);
      });
      return { ...group, permissions };
    }).filter((group) => group.permissions.length > 0);
  }, [catalog, query, pt]);

  const toggleOpen = (name) => {
    const next = new Set(open);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setOpen(next);
  };

  const { leaving, close } = useOverlay(onClose, { busy });

  return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${close}>
    <div
      class=${leavingClass('mcsh-su-modal-scrim', leaving)}
      onClick=${(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div class="mcsh-su-modal" role="dialog" aria-modal="true">
        <div class="mcsh-su-modal-head">
          <div class="mcsh-su-modal-mark">
            <${Icon} name=${mode === 'add' ? 'plus' : 'pencil'} size=${20} />
          </div>
          <div>
            <h2 class="mcsh-su-modal-title">
              ${mode === 'add'
                ? tt('subusers.addSubuser')
                : tt('subusers.editPermissionsFor', { username: username || 'User' })}
            </h2>
            <p class="mcsh-su-modal-sub">${tt(mode === 'add' ? 'subusers.grantAccess' : 'subusers.modifyAccess')}</p>
          </div>
          <button type="button" class="mcsh-su-modal-close" onClick=${close} aria-label=${tt('subusers.cancel')}>
            <${Icon} name="x" size=${18} />
          </button>
        </div>

        <div class="mcsh-su-modal-body">
          ${error
            && html`
              <div class="mcsh-su-error">
                <span class="mcsh-su-error-icon"><${Icon} name="x" size=${12} /></span>
                <p>${error}</p>
              </div>
            `}

          ${mode === 'add'
            && html`
              <${Field} label=${tt('subusers.usernameOrEmail')}>
                <input
                  class="mcsh-input"
                  type="text"
                  maxlength="255"
                  value=${identity}
                  placeholder=${tt('subusers.usernameOrEmailPlaceholder')}
                  disabled=${busy}
                  onInput=${(e) => onIdentity(e.target.value)}
                />
              <//>
              <p class="mcsh-su-hint">
                <${Icon} name="users" size=${14} />
                ${tt('subusers.accountRequired')}
              </p>
            `}

          <div class="mcsh-su-presets-head">
            <p class="mcsh-su-presets-title">${tt('subusers.permissionPresets')}</p>
            <p class="mcsh-su-presets-desc">${tt('subusers.permissionPresetsDesc')}</p>
          </div>
          <div class="mcsh-su-presets">
            <button type="button" class="mcsh-su-preset mcsh-su-preset--full" onClick=${() => setSelected(presetPermissions('admin', catalog))}>
              <span class=${`mcsh-su-preset-icon ${PRESET_ICON.full}`}><${Icon} name="shield" size=${16} /></span>
              <span>
                <span class="mcsh-su-preset-name">${tt('subusers.fullAccess')}</span>
                ${/* Counted off the catalog: the live page wrote "35" in and
                     it stayed 35 after snapshots made it 40. */ ''}
                <span class="mcsh-su-preset-desc">${tt('subusers.fullAccessDesc', { count: catalog.length })}</span>
              </span>
            </button>
            <button type="button" class="mcsh-su-preset mcsh-su-preset--read" onClick=${() => setSelected(presetPermissions('readonly', catalog))}>
              <span class=${`mcsh-su-preset-icon ${PRESET_ICON.read}`}><${Icon} name="eye" size=${16} /></span>
              <span>
                <span class="mcsh-su-preset-name">${tt('subusers.readOnlyAccess')}</span>
                <span class="mcsh-su-preset-desc">${tt('subusers.readOnlyDesc')}</span>
              </span>
            </button>
            <button type="button" class="mcsh-su-preset mcsh-su-preset--basic" onClick=${() => setSelected(presetPermissions('basic', catalog))}>
              <span class=${`mcsh-su-preset-icon ${PRESET_ICON.basic}`}><${Icon} name="zap" size=${16} /></span>
              <span>
                <span class="mcsh-su-preset-name">${tt('subusers.basicAccess')}</span>
                <span class="mcsh-su-preset-desc">${tt('subusers.basicAccessDesc')}</span>
              </span>
            </button>
          </div>

          <div class="mcsh-su-custom-head">
            <p class="mcsh-su-presets-title">${tt('subusers.customPermissions')}</p>
            <p class="mcsh-su-presets-desc">${tt('subusers.customPermissionsDesc')}</p>
          </div>
          <label class="mcsh-su-search">
            <${Icon} name="search" size=${16} />
            <input
              type="search"
              maxlength="200"
              value=${query}
              placeholder=${tt('subusers.searchPermissions')}
              onInput=${(e) => setQuery(e.target.value)}
            />
          </label>

          <div class="mcsh-su-groups">
            ${groups.length === 0
              && html`<p class="mcsh-su-none">${tt('subusers.noPermissionsFound', { query })}</p>`}
            ${groups.map((group) => {
              const opened = open.has(group.name);
              const all = groupSelected(group.permissions, selected, catalog);
              const some = groupPartial(group.permissions, selected, catalog);
              const picked = group.permissions.filter((perm) => selected.includes(perm)).length;
              return html`
                <div class="mcsh-su-group">
                  <div class="mcsh-su-group-head">
                    <label class="mcsh-su-group-check">
                      <input
                        type="checkbox"
                        checked=${all}
                        ref=${(el) => {
                          if (el) el.indeterminate = some;
                        }}
                        onChange=${() => setSelected(toggleGroup(selected, group.permissions, catalog))}
                      />
                      <button type="button" class="mcsh-su-group-toggle" onClick=${() => toggleOpen(group.name)}>
                        <${Icon} name=${opened ? 'chevron-down' : 'chevron-right'} size=${16} />
                        <span>${group.name}</span>
                        <span class="mcsh-su-group-count">${picked}/${group.permissions.length}</span>
                      </button>
                    </label>
                  </div>
                  ${opened
                    && html`
                      <div class="mcsh-su-group-body">
                        ${group.permissions.map(
                          (perm) => html`
                            <label
                              class=${perm === 'settings.reinstall' ? 'mcsh-su-perm mcsh-su-perm--warn' : 'mcsh-su-perm'}
                              title=${perm === 'settings.reinstall' ? tt('subusers.reinstallWarning') : ''}
                            >
                              <input
                                type="checkbox"
                                checked=${selected.includes(perm)}
                                onChange=${() => setSelected(toggleList(selected, perm))}
                              />
                              <span>
                                ${perm === 'settings.reinstall'
                                  && html`<${Icon} name="alert-triangle" size=${13} />`}
                                ${pt(perm)}
                              </span>
                            </label>
                          `,
                        )}
                      </div>
                    `}
                </div>
              `;
            })}
          </div>
        </div>

        <div class="mcsh-su-modal-foot">
          <div class="mcsh-su-count">
            <span class=${selected.length ? 'mcsh-su-count-dot mcsh-su-count-dot--on' : 'mcsh-su-count-dot'}></span>
            <span>
              ${selected.length ? selectedCountLabel(tt, selected.length) : tt('subusers.noPermissionsSelected')}
            </span>
          </div>
          <div class="mcsh-su-foot-actions">
            <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${close}>
              ${tt('subusers.cancel')}
            </button>
            <button
              type="button"
              class="mcsh-btn mcsh-btn-accent"
              disabled=${busy || selected.length === 0}
              onClick=${onSubmit}
            >
              ${busy
                ? tt(mode === 'add' ? 'subusers.adding' : 'subusers.updating')
                : tt(mode === 'add' ? 'subusers.addSubuserBtn' : 'subusers.updatePermissions')}
            </button>
          </div>
        </div>
      </div>
    </div>
    <//>
    <//>
  `;
}

export function SubusersTab({ uuid, server }) {
  const tt = useT('server');
  const pt = useT('permissions');
  const owner = server?.is_owner !== false;
  const myId = server?.viewer_customer_id || server?.org_customer_id || server?.customer_id;
  // The list and the permission catalog are read through the panel's cache: a
  // visit after the first draws them at once and asks again in the background.
  const listRes = useResource(
    `${uuid}:subusers`,
    async () => {
      const list = await api.get(`portal/servers/${uuid}/users`);
      return Array.isArray(list)
        ? list.map((row) => ({ ...row, permissions: Array.isArray(row.permissions) ? row.permissions : [] }))
        : [];
    },
    { words: (err) => formatApiError(err) || tt('subusers.failedToLoad') },
  );
  const permsRes = useResource(
    `${uuid}:subusers:permissions`,
    () => api.get(`portal/servers/${uuid}/permissions`).catch(() => FALLBACK_FROM_LIB).then(normalizeCatalog),
  );
  const rows = listRes.data || NO_ROWS;
  const catalog = permsRes.data || NO_ROWS;
  // A card names its access level from the catalog, so the cards wait for both.
  const loading = (!listRes.data && !listRes.error) || !permsRes.data;
  const [actionError, setActionError] = useState('');
  const error = actionError || (listRes.data ? '' : listRes.error);
  const setError = setActionError;
  const [modal, setModal] = useState(null);
  const { confirm: confirmDialog, modal: confirmModal } = useConfirm();
  const [identity, setIdentity] = useState('');
  const [selected, setSelected] = useState([]);
  const [busy, setBusy] = useState(false);
  const [removingId, setRemovingId] = useState(null);
  const [formError, setFormError] = useState('');
  const load = async () => {
    setActionError('');
    await listRes.reload();
  };

  // Another browser tab that changed the list says so through storage.
  useEffect(() => {
    if (!uuid) return undefined;
    const onStorage = (event) => {
      if (event.key === `su-rev:${uuid}`) load();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [uuid]);

  const bumpTabs = () => {
    try { localStorage.setItem(`su-rev:${uuid}`, String(Date.now())); } catch { /* ignore */ }
  };

  const openAdd = () => {
    setModal('add');
    setIdentity('');
    setSelected([]);
    setFormError('');
  };

  const openEdit = (row) => {
    setModal(row);
    setIdentity('');
    setSelected(Array.isArray(row.permissions) ? row.permissions.slice() : []);
    setFormError('');
  };

  const closeModal = () => {
    if (busy) return;
    setModal(null);
    setFormError('');
  };

  const submit = async () => {
    if (modal === 'add' && !identity.trim()) {
      setFormError(tt('subusers.enterUsername'));
      return;
    }
    if (!selected.length) {
      setFormError(tt('subusers.selectPermission'));
      return;
    }
    setBusy(true);
    setFormError('');
    try {
      if (modal === 'add') {
        const created = await api.post(`portal/servers/${uuid}/users`, {
          username_or_email: identity.trim(),
          permissions: selected,
        });
        showToast(created?.status === 'pending' ? tt('subusers.inviteSent') : tt('subusers.addedToast'));
      } else {
        await api.put(`portal/servers/${uuid}/users/${modal.id}`, { permissions: selected });
        showToast(tt('subusers.updatedToast'));
      }
      bumpTabs();
      await load();
      setModal(null);
    } catch (err) {
      setFormError(
        formatApiError(err) || tt(modal === 'add' ? 'subusers.failedToAdd' : 'subusers.failedToUpdate'),
      );
    } finally {
      setBusy(false);
    }
  };

  const remove = async (row) => {
    const ok = await confirmDialog({
      title: tt('subusers.removeTitle'),
      body: html`<p>${tt('subusers.removeConfirm')}</p>`,
      confirmLabel: tt('subusers.removeAction'),
      cancelLabel: tt('subusers.cancel'),
      danger: true,
    });
    if (!ok) return;
    if (removingId) return;
    setRemovingId(row.id);
    try {
      await api.delete(`portal/servers/${uuid}/users/${row.id}`);
      showToast(tt('subusers.removedToast'));
      bumpTabs();
      await load();
    } catch (err) {
      if (err?.status === 404) {
        await load();
        return;
      }
      setError(formatApiError(err) || tt('subusers.failedToRemove'));
    } finally {
      setRemovingId(null);
    }
  };

  const leave = async () => {
    const ok = await confirmDialog({
      title: tt('subusers.leaveServer'),
      body: html`<p>${tt('subusers.leaveConfirm')}</p>`,
      confirmLabel: tt('subusers.leaveServer'),
      cancelLabel: tt('subusers.cancel'),
      danger: true,
    });
    if (!ok) return;
    if (removingId) return;
    setRemovingId('me');
    try {
      await api.post(`portal/servers/${uuid}/users/leave`);
      showToast(tt('subusers.leftServer'));
      go('/servers')({ preventDefault() {} });
    } catch (err) {
      setError(formatApiError(err) || tt('subusers.failedToRemove'));
      setRemovingId(null);
    }
  };

  const adding = modal === 'add';
  const editing = modal && modal !== 'add';

  return html`
    <div class="mcsh-su">
      <div class="mcsh-su-head">
        <div class="mcsh-su-copy">
          <span class="mcsh-su-mark"><${Icon} name="users" size=${20} /></span>
          <div>
            <h2 class="mcsh-h4">${tt('subusers.title')}</h2>
            <p class="mcsh-muted mcsh-sm">${tt('subusers.subtitle')}</p>
          </div>
        </div>
        ${owner && html`
        <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-su-add" onClick=${openAdd}>
          <${Icon} name="plus" size=${16} />
          ${tt('subusers.addSubuser')}
        </button>
        `}
        ${!owner && html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${removingId === 'me'} onClick=${leave}>
          ${tt('subusers.leaveServer')}
        </button>
        `}
      </div>

      ${error && html`<p class="mcsh-su-load-error">${error}</p>`}

      ${loading
        ? html`
            <div class="mcsh-su-list" aria-hidden="true">
              <div class="mcsh-skel mcsh-su-card-skel"></div>
            </div>
          `
        : rows.length === 0
        ? html`
            <div class="mcsh-su-empty">
              <${Icon} name="users" size=${64} class="mcsh-su-empty-icon" />
              <h3>${tt('subusers.noSubusers')}</h3>
              <p>${owner ? tt('subusers.noSubusersDesc') : tt('subusers.ownerOnlyHint')}</p>
              ${owner && html`
              <button type="button" class="mcsh-btn mcsh-btn-accent" onClick=${openAdd}>
                <${Icon} name="plus" size=${16} />
                ${tt('subusers.addFirstSubuser')}
              </button>
              `}
            </div>
          `
        : html`
            <div class="mcsh-su-list">
              ${rows.map(
                (row) => html`
                  <${SubuserCard}
                    key=${row.id}
                    row=${row}
                    catalog=${catalog}
                    tt=${tt}
                    pt=${pt}
                    onEdit=${openEdit}
                    onDelete=${remove}
                    owner=${owner}
                    busy=${removingId === row.id}
                    mine=${myId && Number(row.org_customer_id) === Number(myId)}
                  />
                `,
              )}
            </div>
          `}

      ${(adding || editing)
        && html`
          <${PermissionModal}
            mode=${adding ? 'add' : 'edit'}
            identity=${identity}
            onIdentity=${setIdentity}
            selected=${selected}
            setSelected=${setSelected}
            catalog=${catalog}
            error=${formError}
            busy=${busy}
            username=${editing ? editing.username : ''}
            tt=${tt}
            pt=${pt}
            onClose=${closeModal}
            onSubmit=${submit}
          />
        `}
      ${confirmModal}
    </div>
  `;
}

const FALLBACK_FROM_LIB = [];
