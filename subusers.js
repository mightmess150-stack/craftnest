/**
 * Subuser presets and access-level detection.
 *
 * Copied from the live panel: a grant is Full / Read-Only / Basic when its
 * selected keys match those sets exactly, otherwise Custom. The catalog the
 * API returns is the source of truth; these helpers only classify it.
 */

export const HIDDEN_PERMISSIONS = [
  'admin.websocket.errors',
  'admin.websocket.install',
  'admin.websocket.transfer',
  'user.create',
  'user.read',
  'user.update',
  'user.delete',
];

export const FALLBACK_PERMISSIONS = [
  'control.console',
  'control.start',
  'control.stop',
  'control.restart',
  'file.create',
  'file.read',
  'file.read-content',
  'file.update',
  'file.delete',
  'file.archive',
  'file.sftp',
  'backup.create',
  'backup.read',
  'backup.delete',
  'backup.download',
  'backup.restore',
  'snapshot.create',
  'snapshot.read',
  'snapshot.delete',
  'snapshot.download',
  'snapshot.restore',
  'allocation.read',
  'allocation.create',
  'allocation.update',
  'allocation.delete',
  'startup.read',
  'startup.update',
  'startup.docker-image',
  'database.create',
  'database.read',
  'database.update',
  'database.delete',
  'database.view_password',
  'schedule.create',
  'schedule.read',
  'schedule.update',
  'schedule.delete',
  'settings.rename',
  'settings.reinstall',
  'websocket.connect',
];

/** Group titles are hardcoded on the live page, not locale keys. */
export const PERMISSION_GROUPS = [
  {
    name: 'Control',
    permissions: ['control.console', 'control.start', 'control.stop', 'control.restart', 'websocket.connect'],
  },
  {
    name: 'File Management',
    permissions: [
      'file.create',
      'file.read',
      'file.read-content',
      'file.update',
      'file.delete',
      'file.archive',
      'file.sftp',
    ],
  },
  {
    // Snapshots are what a customer takes now; backups are the older, server-
    // bound copies that still list and restore. Ahead of Backup Operations
    // because it is the group an owner sharing a server is actually deciding
    // about. Not on the live page, which predates snapshots.
    name: 'Snapshots',
    permissions: ['snapshot.create', 'snapshot.read', 'snapshot.delete', 'snapshot.download', 'snapshot.restore'],
  },
  {
    name: 'Backup Operations',
    permissions: ['backup.create', 'backup.read', 'backup.delete', 'backup.download', 'backup.restore'],
  },
  {
    name: 'Resource Allocation',
    permissions: ['allocation.read', 'allocation.create', 'allocation.update', 'allocation.delete'],
  },
  {
    name: 'Startup / Runtime Configuration',
    permissions: ['startup.read', 'startup.update', 'startup.docker-image'],
  },
  {
    name: 'Database Management',
    permissions: [
      'database.create',
      'database.read',
      'database.update',
      'database.delete',
      'database.view_password',
    ],
  },
  {
    name: 'Scheduling',
    permissions: ['schedule.create', 'schedule.read', 'schedule.update', 'schedule.delete'],
  },
  {
    name: 'Settings',
    permissions: ['settings.rename', 'settings.reinstall'],
  },
];

export function normalizeCatalog(raw) {
  let list = [];
  if (Array.isArray(raw)) list = raw;
  else if (raw && typeof raw === 'object') {
    Object.values(raw).forEach((value) => {
      if (Array.isArray(value)) list = list.concat(value);
    });
  }
  if (!list.length) list = FALLBACK_PERMISSIONS.slice();
  return list.filter((perm) => perm && !HIDDEN_PERMISSIONS.includes(perm));
}

export function sameSet(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  const have = new Set(left);
  return right.every((item) => have.has(item));
}

export function readOnlySet(catalog) {
  return catalog.filter(
    (perm) => perm.includes('.read') || perm === 'control.console' || perm === 'websocket.connect',
  );
}

export function basicSet(catalog) {
  const wanted = [
    'control.console',
    'control.start',
    'control.stop',
    'control.restart',
    'websocket.connect',
    'file.read',
    'file.read-content',
    'file.create',
  ];
  return wanted.filter((perm) => catalog.includes(perm));
}

export function presetPermissions(kind, catalog) {
  if (kind === 'admin') return catalog.slice();
  if (kind === 'readonly') return readOnlySet(catalog);
  if (kind === 'basic') return basicSet(catalog);
  return [];
}

/** @returns {'full' | 'read' | 'basic' | 'custom'} */
export function accessLevel(permissions, catalog) {
  const selected = Array.isArray(permissions) ? permissions : [];
  if (!selected.length) return 'custom';
  if (sameSet(selected, catalog)) return 'full';
  if (sameSet(selected, readOnlySet(catalog))) return 'read';
  if (sameSet(selected, basicSet(catalog))) return 'basic';
  return 'custom';
}

export function levelLabel(level, tt) {
  if (level === 'full') return tt('subusers.fullAccess');
  if (level === 'read') return tt('subusers.readOnlyAccess');
  if (level === 'basic') return tt('subusers.basicAccess');
  return tt('subusers.customPermissions');
}

export function groupSelected(groupPerms, selected, catalog) {
  const available = groupPerms.filter((perm) => catalog.includes(perm));
  return available.length > 0 && available.every((perm) => selected.includes(perm));
}

export function groupPartial(groupPerms, selected, catalog) {
  const available = groupPerms.filter((perm) => catalog.includes(perm));
  const count = available.filter((perm) => selected.includes(perm)).length;
  return count > 0 && count < available.length;
}

export function toggleList(selected, perm) {
  return selected.includes(perm) ? selected.filter((item) => item !== perm) : selected.concat(perm);
}

export function allows(server, perm) {
  if (!server || server.is_owner !== false) return true;
  const perms = Array.isArray(server.permissions) ? server.permissions : [];
  if (perms.includes('*') || perms.includes(perm)) return true;
  const category = String(perm || '').split('.')[0];
  return Boolean(category) && perms.includes(`${category}.*`);
}

export function isPendingInvite(row) {
  return row?.kind === 'invite' || row?.status === 'pending';
}

export function toggleGroup(selected, groupPerms, catalog) {
  const available = groupPerms.filter((perm) => catalog.includes(perm));
  if (available.every((perm) => selected.includes(perm))) {
    return selected.filter((perm) => !available.includes(perm));
  }
  const next = selected.slice();
  available.forEach((perm) => {
    if (!next.includes(perm)) next.push(perm);
  });
  return next;
}
