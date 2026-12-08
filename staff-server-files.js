/**
 * The Files tab on the staff server page.
 *
 * A directory listing with breadcrumbs, an editor for text files (saved with
 * the hash the editor loaded so a customer's concurrent change is a 409, not
 * an overwrite), upload, pull from a URL, download, new folder, rename, copy,
 * permissions, delete, compress and extract. Every write goes through the
 * staff routes and lands in the audit log with the path.
 *
 * The listing is a `DataTable` whose rows open. It sorts by name, size and
 * date, folders first. The row's own controls (the tick, download,
 * extract, rename, and a ⋯ menu for copy and permissions) answer for
 * themselves. New folder, rename, permissions and pull ask in a `StaffModal`;
 * delete and copy ask through `useStaffConfirm`, naming what goes. A pull
 * runs on the node: the panel polls `files/pull/status` and shows the
 * progress in a `Callout` until the file is on the disk.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { getStaffToken } from '../staff-auth.js';
import { ORG_SLUG } from '../api.js';
import { Icon } from '../lib/icons.js';
import { bytes } from '../lib/format.js';
import { isArchive, isDirectory, isEditable, listingEntries, looksBinary, sortEntries } from '../lib/file-manager.js';
import { showToast } from './toast.js';
import { Tick } from './staff-fleet-bulk.js';
import {
  Button, Callout, Checkbox, DataTable, Facts, Field, IconButton, LoadError, Menu, Meter, Panel, Segmented, StaffModal, TextInput, ago, describe, toDate, useLoad, useStaffConfirm, when,
} from './staff-ui.js';
import { isNodeUnreachable } from '../lib/staff-node-outage.js';

const html = htm.bind(h);

const MAX_EDIT_BYTES = 2 * 1024 * 1024;
/** How often the panel asks the node about a running pull. */
const PULL_POLL_MS = 1500;
/** Polls with the download missing from the node's list before a started pull is taken as finished. */
const PULL_IDLE_POLLS = 6;

function join(dir, name) {
  return `${dir === '/' ? '' : dir}/${name}`;
}

function parentOf(dir) {
  if (dir === '/' || !dir) return '/';
  const parts = dir.split('/').filter(Boolean);
  parts.pop();
  return parts.length ? `/${parts.join('/')}` : '/';
}

function crumbs(dir) {
  const parts = dir.split('/').filter(Boolean);
  const out = [{ label: 'root', path: '/' }];
  let acc = '';
  for (const p of parts) {
    acc += `/${p}`;
    out.push({ label: p, path: acc });
  }
  return out;
}

const isDir = (f) => isDirectory(f);

function editable(f) {
  if (isDir(f)) return false;
  if (Number(f.size) > MAX_EDIT_BYTES) return false;
  return isEditable(f) || (!f.mimetype && !String(f.name).includes('.'));
}

function iconFor(f) {
  if (isDir(f)) return 'folder';
  if (isArchive(f.name)) return 'archive';
  if (/\.(jar)$/i.test(f.name)) return 'package';
  if (/\.(png|jpe?g|gif|webp|svg)$/i.test(f.name)) return 'image';
  return editable(f) ? 'file-text' : 'file';
}

const items = (n) => `${n} item${n === 1 ? '' : 's'}`;

/** `server.jar` → `server copy.jar`: the name the node gives a copy made beside the original. */
export function copyName(name) {
  const dot = String(name).lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)} copy${name.slice(dot)}` : `${name} copy`;
}

// --- permissions ------------------------------------------------------------------
//
// The API takes an octal mode per file (`0644`, `755`); the dialog shows it as
// the three-by-three grid people actually think in and keeps the two in step.

const WHO = [['Owner', 0], ['Group', 1], ['Others', 2]];
const BITS = [['Read', 4], ['Write', 2], ['Execute', 1]];
const MODE_RE = /^0?[0-7]{3}$/;

/** `755` or `0755` → `0755`; anything else unchanged (the field says why). */
export const octalMode = (mode) => (MODE_RE.test(mode) ? `0${String(mode).slice(-3)}` : mode);

/** The mode a listing entry carries: `mode_bits` when the node sends it, else read off `-rwxr-xr--`; a sensible default otherwise. */
export function octalOf(f) {
  const bits = String(f?.mode_bits ?? '').replace(/^0o/, '');
  if (/^[0-7]{3,4}$/.test(bits)) return octalMode(bits);
  const sym = String(f?.mode || '');
  if (/^[-dl][-rwxsStT]{9}$/.test(sym)) {
    const digits = [1, 4, 7].map((at) => sym.slice(at, at + 3).split('').reduce((n, ch, k) => n + (ch !== '-' && ch !== 'S' && ch !== 'T' ? BITS[k][1] : 0), 0));
    return `0${digits.join('')}`;
  }
  return isDirectory(f) ? '0755' : '0644';
}

const digitsOf = (mode) => String(mode).slice(-3).padStart(3, '0').split('').map((d) => Number(d) || 0);
export const hasBit = (mode, who, bit) => MODE_RE.test(mode) && Boolean(digitsOf(mode)[who] & bit);
export function flipBit(mode, who, bit, on) {
  const digits = digitsOf(MODE_RE.test(mode) ? mode : '0644');
  digits[who] = on ? digits[who] | bit : digits[who] & ~bit;
  return `0${digits.join('')}`;
}

/** The mode as a sentence: "Owner reads, writes and runs it; group and others read and run it". */
export function describeMode(mode) {
  if (!MODE_RE.test(mode)) return '';
  const digits = digitsOf(mode);
  const verbs = (d) => [d & 4 && 'read', d & 2 && 'write', d & 1 && 'run'].filter(Boolean);
  const groups = [];
  WHO.forEach(([label, who]) => {
    const v = verbs(digits[who]);
    const last = groups[groups.length - 1];
    if (last && last.text === v.join('+')) last.names.push(label.toLowerCase());
    else groups.push({ names: [label.toLowerCase()], text: v.join('+'), verbs: v });
  });
  const say = (g) => `${g.names.join(' and ')} ${g.verbs.length ? (g.verbs.length === 1 ? g.verbs[0] : `${g.verbs.slice(0, -1).join(', ')} and ${g.verbs[g.verbs.length - 1]}`) : 'do nothing'}`;
  const sentence = groups.map(say).join('; ');
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/** The octal mode and the grid, for one entry or a selection; `Set permissions` posts `files/chmod`. */
function PermissionsDialog({ names, entries, subtitle, busy, onSubmit, onClose }) {
  const one = entries.length === 1 ? entries[0] : null;
  // Start from the mode the selection already has when it agrees; a mixed selection starts from the usual file mode.
  const [mode, setMode] = useState(() => {
    const modes = new Set(entries.map(octalOf));
    return modes.size === 1 ? [...modes][0] : '0644';
  });
  const valid = MODE_RE.test(mode);
  const submit = (e) => {
    e?.preventDefault();
    if (valid && !busy) onSubmit(octalMode(mode));
  };
  const footer = html`
    <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
    <${Button} type="submit" form="staff-file-mode" variant="accent" icon="key" disabled=${!valid} loading=${busy}>Set permissions<//>
  `;
  return html`
    <${StaffModal} title=${one ? `Permissions of ${one.name}` : `Permissions of ${items(names.length)}`} subtitle=${subtitle} icon="key" size="sm" busy=${busy} onClose=${onClose} footer=${footer}>
      <form id="staff-file-mode" class="mcsh-stack" onSubmit=${submit}>
        <${Field} label="Mode" id="staff-file-mode-input" hint=${valid ? describeMode(mode) : undefined} error=${valid ? undefined : 'Three octal digits, such as 644 or 755'}>
          <${TextInput} value=${mode} mono autofocus autocomplete="off" spellcheck="false" maxlength="4" onChange=${setMode} />
        <//>
        <${Facts} cols=${3} items=${WHO.map(([label, who]) => ({
          label,
          value: html`
            <div class="mcsh-stack">
              ${BITS.map(([verb, bit]) => html`<${Checkbox} key=${verb} checked=${hasBit(mode, who, bit)} disabled=${busy} label=${verb} onChange=${(on) => setMode(flipBit(mode, who, bit, on))} />`)}
            </div>
          `,
        }))} />
        ${!one && html`<p class="mcsh-quiet mcsh-xs">Applies to all ${items(names.length)} selected${entries.some(isDirectory) ? ', folders included but not their contents' : ''}.</p>`}
      </form>
    <//>
  `;
}

// --- pull from a URL -----------------------------------------------------------------

const URL_RE = /^https?:\/\/\S+$/i;

/** The name the node gives a pull without a `filename`: the last segment of the URL's path. */
export function pulledName(url, filename) {
  const clean = String(filename || '').trim();
  if (clean) return clean;
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).pop();
    return last ? decodeURIComponent(last) : '';
  } catch {
    return '';
  }
}

/** `{ downloads: [{ identifier, progress }] }` from the node → `[{ id, pct }]`, progress 0–1 or 0–100 either way. */
export function pullDownloads(status) {
  const list = status?.downloads || status?.Downloads || [];
  if (!Array.isArray(list)) return [];
  return list.map((d) => {
    const raw = d.Progress ?? d.progress;
    const pct = typeof raw === 'number' && Number.isFinite(raw) ? Math.min(100, Math.round(raw <= 1 ? raw * 100 : raw)) : null;
    return { id: d.Identifier || d.identifier || d.id || null, pct };
  });
}

/** The URL and, optionally, the name to save it under; the folder is the one open. */
function PullDialog({ dir, serverName, busy, onSubmit, onClose }) {
  const [url, setUrl] = useState('');
  const [filename, setFilename] = useState('');
  const cleanUrl = url.trim();
  const cleanName = filename.trim();
  const urlOk = URL_RE.test(cleanUrl);
  const nameOk = !cleanName.includes('/');
  const ready = urlOk && nameOk;
  const saved = pulledName(cleanUrl, cleanName);
  const submit = (e) => {
    e?.preventDefault();
    if (ready && !busy) onSubmit({ url: cleanUrl, filename: cleanName || null });
  };
  const footer = html`
    <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
    <${Button} type="submit" form="staff-file-pull" variant="accent" icon="cloud" disabled=${!ready} loading=${busy}>Pull file<//>
  `;
  return html`
    <${StaffModal} title="Pull a file from a URL" subtitle=${`Into ${dir} on ${serverName}`} icon="cloud" size="sm" busy=${busy} onClose=${onClose} footer=${footer}>
      <form id="staff-file-pull" class="mcsh-stack" onSubmit=${submit}>
        <${Field} label="URL" id="staff-file-pull-url" required hint="The node downloads it directly, so a large file does not pass through your browser." error=${cleanUrl && !urlOk ? 'An http:// or https:// address' : undefined}>
          <${TextInput} type="url" maxlength="2048" value=${url} placeholder="https://cdn.example.com/plugins/Chunky-1.4.jar" mono autofocus autocomplete="off" spellcheck="false" onChange=${setUrl} />
        <//>
        <${Field} label="Save as" id="staff-file-pull-name" optional hint=${saved && !cleanName ? `Kept as ${saved}, the name at the end of the URL` : 'One name, not a path'} error=${nameOk ? undefined : 'One name, not a path: no slashes'}>
          <${TextInput} maxlength="255" value=${filename} placeholder=${saved || 'Chunky-1.4.jar'} mono autocomplete="off" spellcheck="false" onChange=${setFilename} />
        <//>
      </form>
    <//>
  `;
}

/** A pull the node is running (or has just finished or refused), inside the panel. */
function PullProgress({ pull, onDismiss }) {
  const where = pull.dir === '/' ? 'the root' : pull.dir;
  if (pull.status === 'error') {
    return html`
      <${Callout} tone="danger" compact=${true} title=${`${pull.name || 'The file'} did not pull`} actions=${html`<${Button} size="sm" variant="ghost" icon="x" onClick=${onDismiss}>Dismiss<//>`}>
        ${pull.error || 'The node stopped the download.'}
      <//>
    `;
  }
  if (pull.status === 'done') {
    return html`
      <${Callout} tone="accent" compact=${true} title=${`${pull.name || 'The file'} is on the server`} actions=${html`<${Button} size="sm" variant="ghost" icon="x" onClick=${onDismiss}>Dismiss<//>`}>
        Pulled into ${where}.
      <//>
    `;
  }
  return html`
    <${Callout} tone="info" compact=${true} icon="cloud" title=${`Pulling ${pull.name || 'a file'} into ${where}`}>
      <p>${pull.pct != null ? `${pull.pct}% downloaded by the node` : 'The node has started the download'}${pull.host ? ` from ${pull.host}` : ''}. The listing refreshes when it lands.</p>
      <${Meter} value=${pull.pct ?? 0} max=${100} label=${`Pull of ${pull.name || 'the file'}`} tone="accent" />
    <//>
  `;
}

/** One text box in a modal: the folder to make or the new name. */
function NameDialog({ title, subtitle, icon, label, initial = '', placeholder, confirmLabel, maxlength = 255, busy, onSubmit, onClose }) {
  const [value, setValue] = useState(initial);
  const clean = value.trim();
  const ready = clean.length > 0 && clean !== initial && !clean.includes('/');
  const submit = (e) => {
    e?.preventDefault();
    if (ready && !busy) onSubmit(clean);
  };
  const footer = html`
    <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
    <${Button} type="submit" form="staff-file-name" variant="accent" icon=${icon} disabled=${!ready} loading=${busy}>${confirmLabel}<//>
  `;
  return html`
    <${StaffModal} title=${title} subtitle=${subtitle} icon=${icon} size="sm" busy=${busy} onClose=${onClose} footer=${footer}>
      <form id="staff-file-name" class="mcsh-stack" onSubmit=${submit}>
        <${Field} label=${label} id="staff-file-name-input" error=${clean.includes('/') ? 'One name, not a path: no slashes' : undefined}>
          <${TextInput} maxlength=${maxlength} value=${value} placeholder=${placeholder} mono autofocus autocomplete="off" spellcheck="false" onChange=${setValue} />
        <//>
      </form>
    <//>
  `;
}

/**
 * `roots` narrows the tab to those folders and what is under them (Tier 2
 * reads a server's logs/ and crash-reports/ and nothing else); without it
 * the whole server is open from `/`.
 */
export function StaffFiles({ uuid, server, canWrite = true, roots = null }) {
  const [dir, setDir] = useState(() => (roots?.length ? roots[0] : '/'));
  const rootOf = (path) => (roots || []).find((r) => path === r || path.startsWith(`${r}/`)) || null;
  const atRoot = roots?.length ? roots.includes(dir) : dir === '/';
  const [editing, setEditing] = useState(null); // { path, name, content, hash, dirty }
  const [busy, setBusy] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [dialog, setDialog] = useState(null); // { kind: 'mkdir' } | { kind: 'rename', name } | { kind: 'mode', names } | { kind: 'pull' }
  // The pull the node is running for this panel: { id, name, host, dir, pct, status: active | done | error, error }.
  const [pull, setPull] = useState(null);
  const uploadRef = useRef(null);
  const { confirm, modal: confirmModal } = useStaffConfirm();
  const serverName = server?.name || server?.hostname || 'the server';

  const listing = useLoad(() => staffApi.get(`staff/servers/${uuid}/files/list?directory=${encodeURIComponent(dir)}`), [uuid, dir]);
  const files = sortEntries(listingEntries(listing.data));

  useEffect(() => { setSelected(new Set()); setDialog(null); }, [dir]);

  // While a pull runs, ask the node every second and a half where it stands.
  // The download leaves the node's list the moment it lands, so "seen, then
  // gone" is the finish; never seen for a few polls means it was over before
  // the first look. The listing is reloaded either way.
  useEffect(() => {
    if (!pull || pull.status !== 'active') return undefined;
    let alive = true;
    let asking = false;
    let seen = false;
    let idle = 0;
    let misses = 0;
    const finish = (status, error) => {
      if (!alive) return;
      alive = false;
      clearInterval(timer);
      setPull((prev) => prev && { ...prev, status, error, pct: status === 'done' ? 100 : prev.pct });
      if (status === 'done') showToast(`${pull.name || 'The file'} pulled into ${pull.dir} on ${serverName}`);
      listing.reload();
    };
    const tick = async () => {
      if (asking || !alive) return;
      asking = true;
      try {
        const status = await staffApi.get(`staff/servers/${uuid}/files/pull/status`);
        misses = 0;
        const list = pullDownloads(status);
        const mine = pull.id ? list.find((d) => d.id === pull.id) : (list.length === 1 ? list[0] : null);
        if (mine) {
          seen = true;
          idle = 0;
          if (alive) setPull((prev) => prev && { ...prev, pct: mine.pct });
        } else {
          idle += 1;
          if (seen || idle >= PULL_IDLE_POLLS) finish('done');
        }
      } catch (err) {
        misses += 1;
        // A 503 that says the node did not answer is not asked again by the timer: the API's sentence ends the pull.
        if (isNodeUnreachable(err)) finish('error', describe(err));
        else if (misses > 8) finish('error', `Lost contact with the node: ${describe(err)}`);
      } finally {
        asking = false;
      }
    };
    const timer = setInterval(tick, PULL_POLL_MS);
    tick();
    return () => { alive = false; clearInterval(timer); };
  }, [pull?.id, pull?.status]);

  /** `failed` is the "Could not …" the error toast opens with; the API's reason follows it. */
  async function run(kind, fn, done, failed) {
    setBusy(kind);
    try {
      const out = await fn();
      if (done) showToast(typeof done === 'function' ? done(out) : done);
      listing.reload();
      return out;
    } catch (err) {
      showToast(failed ? `${failed} · ${describe(err)}` : describe(err), 'error');
      return undefined;
    } finally {
      setBusy('');
    }
  }

  const open = async (f) => {
    if (isDir(f)) { setDir(join(dir, f.name)); return; }
    if (!editable(f)) { download(f); return; }
    const path = join(dir, f.name);
    setBusy('open');
    try {
      const data = await staffApi.get(`staff/servers/${uuid}/files/contents?path=${encodeURIComponent(path)}`);
      if (looksBinary(data?.content)) { showToast(`Could not open ${f.name} · it is binary; download it instead`, 'error'); return; }
      setEditing({ path, name: f.name, content: data?.content ?? '', hash: data?.hash ?? null, dirty: false });
    } catch (err) {
      showToast(`Could not open ${f.name} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const save = () => run('save', async () => {
    const out = await staffApi.post(`staff/servers/${uuid}/files/write`, { path: editing.path, content: editing.content, expected_hash: editing.hash });
    setEditing((prev) => prev && { ...prev, hash: out?.hash ?? prev.hash, dirty: false });
  }, `${editing.name} saved on ${serverName}`, `Could not save ${editing.name} on ${serverName}`);

  const download = async (f) => {
    const path = join(dir, f.name);
    setBusy('download');
    try {
      const res = await fetch(`/api/v1/orgs/${ORG_SLUG}/staff/servers/${uuid}/files/download?path=${encodeURIComponent(path)}`, {
        headers: { Authorization: `Bearer ${getStaffToken()}` },
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`the node answered ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = f.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (err) {
      showToast(`Could not download ${f.name} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const upload = (e) => {
    const chosen = Array.from(e.target.files || []);
    e.target.value = '';
    if (!chosen.length) return;
    const count = `${chosen.length} file${chosen.length === 1 ? '' : 's'}`;
    run('upload', async () => {
      const form = new FormData();
      for (const file of chosen) form.append('files', file, file.name);
      const out = await staffApi.post(`staff/servers/${uuid}/files/upload?directory=${encodeURIComponent(dir)}`, form);
      if (out?.failed?.length) showToast(`Could not upload ${out.failed.length} of the ${count} · the node refused them`, 'error');
    }, `${count} uploaded to ${serverName}${dir === '/' ? '' : ` at ${dir}`}`, `Could not upload ${count} to ${serverName}`);
  };

  const mkdir = (name) => run('mkdir', () => staffApi.post(`staff/servers/${uuid}/files/mkdir`, { root: dir, name }), `Folder ${name} created`, `Could not create the folder ${name}`).then(() => setDialog(null));

  const rename = (to) => {
    const from = dialog?.name;
    if (!from) return;
    run('rename', () => staffApi.post(`staff/servers/${uuid}/files/rename`, { root: dir, files: [{ from, to }] }), `${from} renamed to ${to}`, `Could not rename ${from}`).then(() => setDialog(null));
  };

  const names = () => Array.from(selected);

  const remove = async () => {
    const list = names();
    if (!list.length) return;
    const one = list.length === 1 ? files.find((f) => f.name === list[0]) : null;
    const what = one ? one.name : items(list.length);
    const ok = await confirm({
      title: `Delete ${what} from ${serverName}?`,
      body: html`<p>Deleted from the customer's server for good. There is no trash to get ${one ? 'it' : 'them'} back from${one && isDir(one) ? ', and everything inside the folder goes with it' : ''}.</p>`,
      confirmLabel: one ? `Delete ${isDir(one) ? 'folder' : 'file'}` : `Delete ${items(list.length)}`,
      danger: true,
      icon: 'trash',
    });
    if (!ok) return;
    run('delete', () => staffApi.post(`staff/servers/${uuid}/files/delete`, { root: dir, files: list }), `${what} deleted from ${serverName}`, `Could not delete ${what} from ${serverName}`);
  };

  const compress = () => {
    const list = names();
    if (!list.length) return;
    run('compress', () => staffApi.post(`staff/servers/${uuid}/files/compress`, { root: dir, files: list }), (out) => `${items(list.length)} compressed${out?.name ? ` into ${out.name}` : ''}`, `Could not compress ${items(list.length)}`);
  };

  const decompress = (f) => run('decompress', () => staffApi.post(`staff/servers/${uuid}/files/decompress`, { root: dir, file: f.name }), `${f.name} extracted into ${dir}`, `Could not extract ${f.name}`);

  // The node copies a file beside itself under "<name> copy<ext>" (a number
  // is added when that name is taken); folders cannot be copied this way.
  const copy = async (f) => {
    const ok = await confirm({
      title: `Copy ${f.name} on ${serverName}?`,
      body: html`<p>A duplicate named <code class="mcsh-staff-code">${copyName(f.name)}</code> appears beside it in ${dir === '/' ? 'the root' : dir}${Number(f.size) > 0 ? `, another ${bytes(f.size)} on the customer's disk` : ''}. The original is untouched.</p>`,
      confirmLabel: 'Copy file',
      icon: 'copy',
    });
    if (!ok) return;
    run(`copy-${f.name}`, () => staffApi.post(`staff/servers/${uuid}/files/copy`, { location: join(dir, f.name) }), `${f.name} copied to ${copyName(f.name)}`, `Could not copy ${f.name}`);
  };

  const chmod = (mode) => {
    const list = dialog?.names || [];
    if (!list.length) return;
    const what = list.length === 1 ? list[0] : items(list.length);
    run('chmod', () => staffApi.post(`staff/servers/${uuid}/files/chmod`, { root: dir, files: list.map((file) => ({ file, mode })) }), `Permissions of ${what} set to ${mode}`, `Could not set the permissions of ${what}`)
      .then((out) => { if (out) setDialog(null); });
  };

  const startPull = async ({ url, filename }) => {
    const name = pulledName(url, filename);
    let host = '';
    try { host = new URL(url).host; } catch { /* the field already refused it */ }
    const out = await run('pull', () => staffApi.post(`staff/servers/${uuid}/files/pull`, { url, destination_path: dir, filename: filename || undefined }), undefined, `Could not pull ${name || 'the file'} onto ${serverName}`);
    if (!out) return;
    setDialog(null);
    setPull({ id: out.identifier || out.Identifier || null, name, host, dir, pct: null, status: 'active', error: '' });
  };

  const toggle = (name) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(name)) next.delete(name); else next.add(name);
    return next;
  });
  const allPicked = files.length > 0 && files.every((f) => selected.has(f.name));
  const togglePage = () => setSelected(() => (allPicked ? new Set() : new Set(files.map((f) => f.name))));

  const leaveEditor = async () => {
    if (editing.dirty) {
      const ok = await confirm({
        title: `Discard the changes to ${editing.name}?`,
        body: html`<p>The edits since the last save are lost; the file on ${serverName} stays as it was.</p>`,
        confirmLabel: 'Discard changes',
        danger: true,
      });
      if (!ok) return;
    }
    setEditing(null);
  };

  if (editing) {
    return html`
      <${Panel} flush=${true} class="mcsh-staff-editor">
        <div class="mcsh-staff-editor__bar">
          <${Button} size="sm" icon="arrow-left" onClick=${leaveEditor}>Back to files<//>
          <code class="mcsh-staff-code mcsh-staff-editor__path" title=${editing.path}>${editing.path}</code>
          <span class="mcsh-staff-editor__actions">
            ${editing.dirty && html`<span class="mcsh-quiet mcsh-xs">Unsaved</span>`}
            ${canWrite && html`<${Button} size="sm" variant="accent" icon="save" disabled=${!editing.dirty} loading=${busy === 'save'} onClick=${save}>Save file<//>`}
          </span>
        </div>
        <textarea
          class="mcsh-staff-editor__text"
          spellcheck="false"
          aria-label=${`Contents of ${editing.path}`}
          readOnly=${!canWrite}
          value=${editing.content}
          onInput=${(e) => setEditing((prev) => ({ ...prev, content: e.target.value, dirty: true }))}
          onKeyDown=${(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); if (editing.dirty && canWrite) save(); } }}
        ></textarea>
        ${confirmModal}
      <//>
    `;
  }

  // Every write a row can have done to it sits behind ⋯ (the node cannot copy a
  // folder); the download stays a one-click icon because a read-only role has it too.
  const rowMenu = (f) => [
    canWrite && isArchive(f.name) && { label: 'Extract here', icon: 'folder-open', hint: `Into ${dir === '/' ? 'the root' : dir}`, onClick: () => decompress(f) },
    { label: 'Rename…', icon: 'pencil', onClick: () => setDialog({ kind: 'rename', name: f.name }) },
    !isDir(f) && { label: 'Copy…', icon: 'copy', hint: `Makes ${copyName(f.name)} beside it`, onClick: () => copy(f) },
    { label: 'Permissions…', icon: 'key', hint: `Now ${octalOf(f)}`, onClick: () => setDialog({ kind: 'mode', names: [f.name] }) },
  ];
  const modeEntries = dialog?.kind === 'mode' ? files.filter((f) => dialog.names.includes(f.name)) : [];

  const columns = [
    canWrite && {
      key: 'pick',
      label: html`<${Tick} checked=${allPicked} indeterminate=${selected.size > 0} onChange=${togglePage} label="Select everything in this folder" />`,
      shrink: true,
      interactive: true,
      render: (f) => html`<${Tick} checked=${selected.has(f.name)} onChange=${() => toggle(f.name)} label=${`Select ${f.name}`} />`,
    },
    {
      key: 'name',
      label: 'Name',
      fill: true,
      sortable: true,
      sortValue: (f) => `${isDir(f) ? '0' : '1'}${String(f.name).toLowerCase()}`,
      render: (f) => html`
        <span class="mcsh-staff-files__name" title=${isDir(f) ? `Open ${f.name}` : editable(f) ? `Edit ${f.name}` : `Download ${f.name}`}>
          <${Icon} name=${iconFor(f)} size=${15} /><span>${f.name}</span>
        </span>
      `,
    },
    { key: 'size', label: 'Size', shrink: true, align: 'num', hideBelow: 'md', sortable: true, sortValue: (f) => (isDir(f) ? -1 : Number(f.size) || 0), render: (f) => (isDir(f) ? html`<span class="mcsh-quiet">—</span>` : bytes(f.size)) },
    {
      key: 'modified',
      label: 'Modified',
      shrink: true,
      hideBelow: 'md',
      sortable: true,
      sortValue: (f) => toDate(f.modified_at || f.modified)?.getTime() ?? 0,
      render: (f) => html`<span class="mcsh-quiet" title=${when(f.modified_at || f.modified)}>${ago(f.modified_at || f.modified)}</span>`,
    },
    {
      key: 'actions',
      label: '',
      shrink: true,
      interactive: true,
      render: (f) => html`
        <div class="mcsh-staff-rowactions">
          ${!isDir(f) && html`<${IconButton} icon="download" label=${`Download ${f.name}`} disabled=${Boolean(busy)} onClick=${() => download(f)} />`}
          ${canWrite && html`<${Menu} ariaLabel=${`More for ${f.name}`} disabled=${Boolean(busy)} items=${rowMenu(f)} />`}
        </div>
      `,
    },
  ];

  return html`
    <${Panel} flush=${true}>
      <div class="mcsh-staff-files__bar">
        <nav class="mcsh-staff-crumbs" aria-label="Path">
          ${roots?.length > 1 && html`<${Segmented} ariaLabel="Folder" value=${rootOf(dir) || roots[0]} onChange=${setDir} options=${roots.map((r) => ({ value: r, label: r.slice(1) }))} />`}
          ${!atRoot && html`<${IconButton} icon="corner-left-up" label="Up one folder" disabled=${listing.loading} onClick=${() => setDir(parentOf(dir))} />`}
          ${crumbs(dir).filter((c) => !roots?.length || rootOf(c.path)).map((c, i, all) => html`
            <span key=${c.path}>
              ${i > 0 && html`<span class="mcsh-staff-crumbs__sep">/</span>`}
              ${i === all.length - 1
                ? html`<strong aria-current="location">${c.label}</strong>`
                : html`<${Button} size="sm" variant="quiet" class="mcsh-staff-crumbs__btn" onClick=${() => setDir(c.path)}>${c.label}<//>`}
            </span>
          `)}
        </nav>
        <div class="mcsh-staff-files__actions">
          ${selected.size > 0 && canWrite && html`
            <${Button} size="sm" icon="archive" disabled=${Boolean(busy)} loading=${busy === 'compress'} onClick=${compress}>Compress ${items(selected.size)}<//>
            <${Button} size="sm" icon="key" disabled=${Boolean(busy)} onClick=${() => setDialog({ kind: 'mode', names: names() })}>Permissions…<//>
            <${Button} size="sm" variant="danger" icon="trash" disabled=${Boolean(busy)} loading=${busy === 'delete'} onClick=${remove}>Delete ${items(selected.size)}…<//>
          `}
          ${canWrite && html`
            <${Button} size="sm" icon="folder-plus" disabled=${Boolean(busy)} onClick=${() => setDialog({ kind: 'mkdir' })}>New folder…<//>
            <${Button} size="sm" icon="upload" disabled=${Boolean(busy)} loading=${busy === 'upload'} onClick=${() => uploadRef.current?.click()}>Upload files…<//>
            <${Button} size="sm" icon="cloud" disabled=${Boolean(busy) || pull?.status === 'active'} title=${pull?.status === 'active' ? 'One pull at a time; the node is still on the last one' : undefined} onClick=${() => setDialog({ kind: 'pull' })}>Pull from URL…<//>
            <input ref=${uploadRef} type="file" multiple hidden aria-hidden="true" tabindex="-1" onChange=${upload} />
          `}
          <${IconButton} icon="refresh-cw" label="Refresh listing" disabled=${listing.loading} loading=${listing.loading && Boolean(listing.data)} onClick=${listing.reload} />
        </div>
      </div>
      ${pull && html`<div class="mcsh-panel__body"><${PullProgress} pull=${pull} onDismiss=${() => setPull(null)} /></div>`}
      ${listing.error && html`<${LoadError} message=${listing.error} onRetry=${listing.reload} />`}
      ${!listing.error && html`
        <${DataTable}
          loading=${listing.loading}
          rows=${files}
          rowKey=${(f) => f.name}
          rowClass=${(f) => (selected.has(f.name) ? 'is-selected' : '')}
          onRow=${open}
          sort=${{ key: 'name', dir: 'asc' }}
          emptyIcon="folder"
          emptyTitle=${dir === '/' ? 'No files on this server yet' : 'Empty folder'}
          emptyBody=${canWrite ? 'Upload something, or make a folder.' : 'Nothing has been written here.'}
          emptyAction=${canWrite && html`<${Button} size="sm" icon="upload" onClick=${() => uploadRef.current?.click()}>Upload files…<//>`}
          columns=${columns}
          class="mcsh-staff-files"
        />
      `}
      ${dialog?.kind === 'mkdir' && html`
        <${NameDialog} title="New folder" subtitle=${`In ${dir} on ${serverName}`} icon="folder-plus" label="Folder name" placeholder="plugins" confirmLabel="Create folder"
          busy=${busy === 'mkdir'} onSubmit=${mkdir} onClose=${() => setDialog(null)} />
      `}
      ${dialog?.kind === 'rename' && html`
        <${NameDialog} title=${`Rename ${dialog.name}`} subtitle=${`In ${dir} on ${serverName}`} icon="pencil" label="New name" initial=${dialog.name} confirmLabel="Rename" maxlength=${1024}
          busy=${busy === 'rename'} onSubmit=${rename} onClose=${() => setDialog(null)} />
      `}
      ${dialog?.kind === 'mode' && html`
        <${PermissionsDialog} names=${dialog.names} entries=${modeEntries} subtitle=${`In ${dir} on ${serverName}`}
          busy=${busy === 'chmod'} onSubmit=${chmod} onClose=${() => setDialog(null)} />
      `}
      ${dialog?.kind === 'pull' && html`
        <${PullDialog} dir=${dir} serverName=${serverName} busy=${busy === 'pull'} onSubmit=${startPull} onClose=${() => setDialog(null)} />
      `}
      ${confirmModal}
    <//>
  `;
}

export { html };
