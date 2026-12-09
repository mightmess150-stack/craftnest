/**
 * What a picked version needs, and which of those to install with it.
 *
 * Required libraries the server lacks are pre-ticked (a Fabric mod's Fabric
 * API, a plugin's ProtocolLib); the customer can untick one they uploaded by
 * hand. Anything the server already has is shown, ticked and locked.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api } from '../api.js';
import { useT } from '../lib/i18n.js';

const html = htm.bind(h);

const FALLBACK_ICON = '/assets/images/resource_icon.png';
const DEPENDENCY_KINDS = new Set(['plugin', 'mod', 'datapack']);

export function useDependencies(uuid, item, versionId, kind) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [chosen, setChosen] = useState([]);

  useEffect(() => {
    if (!uuid || !item?.source_uuid || !item?.identifier || !versionId || !DEPENDENCY_KINDS.has(kind)) {
      setData(null);
      setChosen([]);
      return undefined;
    }
    let alive = true;
    setLoading(true);
    api
      .get(
        `portal/servers/${uuid}/software/dependencies/${encodeURIComponent(item.source_uuid)}/${encodeURIComponent(item.identifier)}`,
        { query: { version: versionId, kind } },
      )
      .then((result) => {
        if (!alive) return;
        setData(result || null);
        setChosen(Array.isArray(result?.missing_required) ? result.missing_required : []);
      })
      .catch(() => {
        if (!alive) return;
        setData(null);
        setChosen([]);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [uuid, item?.source_uuid, item?.identifier, versionId, kind]);

  const toggle = (identifier) => {
    setChosen((prev) => (prev.includes(identifier) ? prev.filter((d) => d !== identifier) : [...prev, identifier]));
  };

  return {
    loading,
    rows: Array.isArray(data?.dependencies) ? data.dependencies : [],
    incompatible: Array.isArray(data?.incompatible) ? data.incompatible : [],
    chosen,
    toggle,
  };
}

export function DependencyPicker({ deps, busy = false }) {
  const tt = useT('server');
  // Nothing is drawn until the lookup has produced something to list. Most
  // plugins need no libraries, and a box that opens to say "Checking
  // dependencies…" only to remove itself a moment later reads as a stutter on
  // every install. The checking hint is shown only over rows already on
  // screen, when a version change re-runs the lookup.
  if (!deps || (!deps.rows.length && !deps.incompatible.length)) return null;
  return html`
    <div class="mcsh-deps">
      <p class="mcsh-mod-ver-label">
        ${tt('addons.alsoNeeds')}
        ${deps.loading && html`<span class="mcsh-deps-checking">${tt('addons.checkingDeps')}</span>`}
      </p>
      ${deps.rows.map((dep) => {
        // A client-side library is listed so the customer sees why it is not
        // offered; the server never gets it.
        const clientOnly = Boolean(dep.client_only) && !dep.installed;
        const locked = dep.installed || dep.installing || clientOnly || busy;
        const checked = dep.installed || dep.installing || (!clientOnly && deps.chosen.includes(dep.identifier));
        return html`
          <label class=${clientOnly ? 'mcsh-dep mcsh-dep--client' : 'mcsh-dep'} key=${dep.identifier}>
            <input type="checkbox" checked=${checked} disabled=${locked} onChange=${() => deps.toggle(dep.identifier)} />
            <span class="mcsh-dep-icon"><img src=${dep.icon_url || FALLBACK_ICON} alt=${dep.name} loading="lazy" /></span>
            <span class="mcsh-dep-body">
              <span class="mcsh-dep-name">${dep.name}</span>
              <span class="mcsh-dep-meta">
                ${dep.installed
                  ? `${tt('addons.depInstalled')}${dep.installed_version ? ` (${dep.installed_version})` : ''}`
                  : dep.installing
                    ? tt('addons.depInstalling')
                    : clientOnly
                      ? tt('addons.depClientOnly')
                      : dep.required
                        ? tt('addons.depRequired')
                        : tt('addons.depOptional')}
              </span>
            </span>
            ${dep.project_url
              && html`<a class="mcsh-dep-link" href=${dep.project_url} target="_blank" rel="noopener noreferrer">${tt('addons.details')}</a>`}
          </label>
        `;
      })}
      ${deps.incompatible.length > 0
        && html`
          <p class="mcsh-deps-conflict">
            ${tt('addons.depConflicts', { names: deps.incompatible.map((d) => d.name).join(', ') })}
          </p>
        `}
    </div>
  `;
}
