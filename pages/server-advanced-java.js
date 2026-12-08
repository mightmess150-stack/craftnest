/**
 * The Java rows of Advanced Settings' General tab: how much memory the
 * server's JVM gets, which Java it runs on, which startup flags it boots
 * with, and the one-shot safe-mode start, each a row in the same settings
 * list.
 *
 * The heap used to be the whole plan. A JVM needs room beside its heap, so a
 * heap that fills the plan lives on the edge of the container's ceiling, and
 * on a free server it reserves memory two players never use. So the heap now
 * defaults below the plan (exactly 2 GB on a free server, 80% on a paid one),
 * and the slider unlocks the rest. The slider is an index over the stops the
 * API returns, drawn as dots on the rail, so the default and the full plan
 * are always positions it can land on; two preset buttons jump to them.
 *
 * The flags are Aikar's set behind one three-way control: Recommended (all of
 * them), Off (none), or Custom, which opens the list for picking. Nothing
 * typed here ever reaches the command line: the panel sends catalog ids, the
 * API stores ids, the node renders catalog strings. A flag the server's Java
 * cannot take is greyed with the reason; the experimental unlock is shown
 * locked when a flag it protects is on, because the server would not boot
 * without it.
 *
 * Every change stages first and a Save button appears only then, so the rows
 * read as settings rather than as a form with a permanently greyed button.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useMemo, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { currentLanguage, intlTag, isolateLtr, useT } from '../lib/i18n.js';
import { useResource } from '../lib/panel-resource.js';
import { reloadSoftwareContext, useSoftwareContext } from '../lib/software-context.js';
import { allows } from '../lib/subusers.js';
import { Select } from '../components/select.js';
import { showToast } from '../components/toast.js';
import { SettingRow } from './server-settings.js';

const html = htm.bind(h);

/** Group order and their label keys; the API's `group` names these. */
export const FLAG_GROUPS = ['optimizations', 'collector', 'tuning', 'sizing', 'diagnostics'];

/** Half the slider thumb: the distance the thumb's centre stops short of each end. */
const HALF_THUMB = '0.625rem';

/** The catalog id of `-XX:+UnlockExperimentalVMOptions`, which the sizing flags need. */
export const UNLOCK_ID = 'unlock-experimental';

/** `2 GB`, `3.5 GB`, `3.2 GB`; under a gigabyte, `512 MB`. The exact MB sits under the value. */
export function formatGb(mb, lang = 'en') {
  const n = Number(mb) || 0;
  if (n < 1024) return isolateLtr(`${n.toLocaleString(intlTag(lang))} MB`);
  return isolateLtr(`${(n / 1024).toLocaleString(intlTag(lang), { minimumFractionDigits: 0, maximumFractionDigits: 1 })} GB`);
}

/** Where the thumb sits for a heap, as an index into the stops. */
export function stopIndexFor(stops, heapMb) {
  const list = Array.isArray(stops) ? stops : [];
  const exact = list.indexOf(heapMb);
  if (exact >= 0) return exact;
  // A stored heap off the grid (an older plan's stop) lands on the nearest.
  let best = 0;
  list.forEach((stop, index) => {
    if (Math.abs(stop - heapMb) < Math.abs(list[best] - heapMb)) best = index;
  });
  return best;
}

/** Why a flag is greyed out, from the gate the API describes. */
export function unavailableReason(tt, entry, java) {
  if (!entry || entry.available) return '';
  if (entry.min_java && (java == null || java < entry.min_java)) {
    return java == null
      ? tt('jvm.needsJavaUnknown', { min: entry.min_java })
      : tt('jvm.needsJava', { min: entry.min_java, java });
  }
  return tt('jvm.notOnJava', { java: java ?? '?' });
}

function sameSet(a, b) {
  const left = new Set(a || []);
  const right = new Set(b || []);
  return left.size === right.size && [...left].every((id) => right.has(id));
}

/** Recommended, Off or Custom, from what is selected against the recommended set. */
export function flagMode(selected, defaults) {
  if (!selected || selected.length === 0) return 'off';
  return sameSet(selected, defaults) ? 'recommended' : 'custom';
}

/**
 * The heap, the Java and the flags, read through the panel's cache: a visit
 * after the first draws the rows at once and asks again in the background,
 * and a save asks again without taking the rows off the screen.
 */
export function useJvmSettings(uuid, { enabled = true } = {}) {
  const active = Boolean(uuid) && enabled;
  const res = useResource(
    active ? `${uuid}:jvm` : `${uuid}:jvm:off`,
    () => (active ? api.get(`portal/servers/${uuid}/software/jvm`) : Promise.resolve(null)),
    { words: (err) => formatApiError(err) || 'load' },
  );
  return {
    view: res.data,
    error: res.data ? '' : res.error,
    loading: active && !res.data && !res.error,
    reload: res.reload,
  };
}

function SaveBar({ saving, onSave, tt }) {
  return html`
    <div class="mcsh-jvm-save">
      <button type="button" class="mcsh-set-save" disabled=${saving} onClick=${onSave}>
        ${saving
          ? html`<${Icon} name="loader" size=${14} class="mcsh-spin-icon" />`
          : html`<${Icon} name="check" size=${14} />`}
        ${tt('jvm.saveChanges')}
      </button>
      <span>${tt('jvm.appliesOnRestart')}</span>
    </div>
  `;
}

export function HeapRow({ uuid, memory, canEdit, onSaved }) {
  const tt = useT('server');
  const lang = currentLanguage();
  const stops = Array.isArray(memory?.stops) && memory.stops.length ? memory.stops : [memory?.heap_mb || 0];
  const stopsKey = stops.join(',');
  const [index, setIndex] = useState(() => stopIndexFor(stops, memory?.heap_mb));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setIndex(stopIndexFor(stops, memory?.heap_mb));
  }, [memory?.heap_mb, stopsKey]);

  const chosen = stops[index] ?? memory?.heap_mb ?? 0;
  const dirty = canEdit && chosen !== memory?.heap_mb;
  const isDefault = chosen === memory?.default_mb;
  const isFull = chosen === memory?.max_mb;
  const fraction = stops.length > 1 ? index / (stops.length - 1) : 1;
  const total = formatGb(memory?.max_mb, lang);

  async function save() {
    setSaving(true);
    try {
      await api.patch(`portal/servers/${uuid}/software/jvm`, { heap_mb: chosen });
      showToast(tt('jvm.saved'), 'ok');
      await onSaved?.();
    } catch (err) {
      showToast(formatApiError(err) || tt('jvm.failed'), 'error');
    } finally {
      setSaving(false);
    }
  }

  const hint = memory?.free ? tt('jvm.heapHintFree', { full: total }) : tt('jvm.heapHint');

  if (!memory?.supported) {
    return html`
      <${SettingRow} id="heap" title=${tt('jvm.heapTitle')} hint=${tt('jvm.heapLocked')}>
        <div class="mcsh-jvm-value">
          <strong>${formatGb(memory?.heap_mb, lang)}</strong>
        </div>
      <//>
    `;
  }

  const pill = isDefault
    ? html`<span class="mcsh-pill mcsh-pill--accent">${tt('jvm.heapDefault')}</span>`
    : isFull
      ? html`<span class="mcsh-pill">${tt('jvm.heapFull')}</span>`
      : html`<span class="mcsh-pill">${tt('jvm.heapCustom')}</span>`;

  return html`
    <${SettingRow} id="heap" title=${tt('jvm.heapTitle')} hint=${hint}>
      <div class="mcsh-jvm-heap">
        <div class="mcsh-jvm-value" aria-live="polite">
          <strong>${formatGb(chosen, lang)}</strong>
          <span class="mcsh-jvm-value__of">${tt('jvm.heapOf', { total })}</span>
          ${pill}
          <span class="mcsh-jvm-value__mb">${isolateLtr(`${(Number(chosen) || 0).toLocaleString(intlTag(lang))} MB`)}</span>
        </div>
        <div class="mcsh-jvm-rail">
          <div class="mcsh-jvm-track">
            <div class="mcsh-jvm-fill" style=${`width: calc(${HALF_THUMB} + (100% - ${HALF_THUMB} * 2) * ${fraction})`}></div>
          </div>
          <div class="mcsh-jvm-ticks" aria-hidden="true">
            ${stops.map((stop, i) => html`
              <span
                key=${stop}
                class=${`mcsh-jvm-tick${i <= index ? ' is-filled' : ''}${stop === memory.default_mb ? ' is-default' : ''}`}
                style=${`left: ${stops.length > 1 ? (i / (stops.length - 1)) * 100 : 100}%`}
              ></span>
            `)}
          </div>
          <input
            type="range"
            class="mcsh-jvm-range"
            min="0"
            max=${Math.max(0, stops.length - 1)}
            step="1"
            value=${index}
            disabled=${!canEdit || saving || stops.length < 2}
            aria-label=${tt('jvm.heapTitle')}
            aria-valuetext=${formatGb(chosen, lang)}
            onInput=${(e) => setIndex(Number(e.target.value))}
            onChange=${(e) => setIndex(Number(e.target.value))}
          />
        </div>
        <div class="mcsh-jvm-scale">
          <span>${formatGb(memory.min_mb, lang)}</span>
          <span>${total}</span>
        </div>
        ${canEdit && html`
          <div class="mcsh-jvm-presets" role="group" aria-label=${tt('jvm.heapTitle')}>
            <button
              type="button"
              class=${`mcsh-jvm-preset${isDefault ? ' is-active' : ''}`}
              disabled=${saving}
              onClick=${() => setIndex(stopIndexFor(stops, memory.default_mb))}
            >${tt('jvm.presetDefault', { value: formatGb(memory.default_mb, lang) })}</button>
            <button
              type="button"
              class=${`mcsh-jvm-preset${isFull ? ' is-active' : ''}`}
              disabled=${saving}
              onClick=${() => setIndex(stops.length - 1)}
            >${tt('jvm.presetFull', { value: total })}</button>
          </div>
        `}
        ${memory.size_tier === 'large' && html`<p class="mcsh-jvm-note">${tt('jvm.largeTier')}</p>`}
        ${dirty && html`<${SaveBar} saving=${saving} onSave=${save} tt=${tt} />`}
      </div>
    <//>
  `;
}

/**
 * Which Minecraft releases need a given Java, as the menu says beside each
 * option. The tiers are the ones the row's hint used to spell out in prose:
 * 1.20.5 and newer need Java 21, 1.17 to 1.20.4 need Java 17, older releases
 * Java 8. A Java between the tiers (11, 16) gets no range rather than a
 * guessed one.
 */
export function javaRangeHint(tt, java) {
  const n = Number(java);
  if (!Number.isFinite(n)) return '';
  if (n >= 21) return tt('jvm.rangeModern');
  if (n >= 17) return tt('jvm.rangeMiddle');
  if (n <= 8) return tt('jvm.rangeLegacy');
  return '';
}

/**
 * Which Java the server runs on: one select over the `java-N` runtimes, the
 * current one chosen. Same family only, because another family is a
 * software change. The flags row re-reads the Java gate after a save.
 *
 * The trigger is one line, the version alone, the height of the address
 * field above; it used to stack the "current" hint under the label and stood
 * twice as tall as every other control in the list. Which releases each Java
 * is for, and which one the server is on now, ride in the menu beside each
 * option, where the choice is made.
 */
export function JavaVersionRow({ uuid, runtime, canEdit, onSaved }) {
  const tt = useT('server');
  const current = runtime?.slug || '';
  const [chosen, setChosen] = useState(current);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setChosen(current);
  }, [current]);

  const options = Array.isArray(runtime?.options) ? runtime.options : [];
  const dirty = canEdit && Boolean(chosen) && chosen !== current;

  async function save() {
    setSaving(true);
    try {
      await api.patch(`portal/servers/${uuid}/software/jvm`, { runtime_template_slug: chosen });
      showToast(tt('jvm.saved'), 'ok');
      await onSaved?.();
    } catch (err) {
      showToast(formatApiError(err) || tt('jvm.failed'), 'error');
    } finally {
      setSaving(false);
    }
  }

  if (!runtime?.supported || !options.length) return null;

  return html`
    <${SettingRow}
      id="java-version"
      title=${tt('jvm.versionTitle')}
      hint=${tt('jvm.versionHint')}
    >
      <div class="mcsh-jvm-version">
        <div class="mcsh-jvm-version__select">
          <${Select}
            id="mcsh-jvm-version"
            class="mcsh-jvm-pick"
            value=${chosen}
            disabled=${!canEdit || saving}
            aria-label=${tt('jvm.versionTitle')}
            options=${options.map((option) => ({
              value: option.slug,
              label: tt('jvm.versionOption', { java: option.java }),
              hint: [
                javaRangeHint(tt, option.java),
                option.slug === current ? tt('jvm.versionCurrent') : '',
              ].filter(Boolean).join(' · '),
            }))}
            onChange=${(value) => setChosen(String(value))}
          />
        </div>
        ${dirty && html`<${SaveBar} saving=${saving} onSave=${save} tt=${tt} />`}
      </div>
    <//>
  `;
}

export function FlagsRow({ uuid, flags, canEdit, effectiveCommand, onSaved }) {
  const tt = useT('server');
  const catalog = Array.isArray(flags?.catalog) ? flags.catalog : [];
  const selected = flags?.selected || [];
  const defaults = flags?.defaults || [];
  const selectedKey = selected.join(',');
  const [picked, setPicked] = useState(() => new Set(selected));
  // The control is a plain radio group: the chosen mode is state, not a
  // reading of the selection. Custom shows the list; Recommended and Off
  // hide it again. A "Show flags" link peeks at it read-only-ish, and
  // ticking a box there is what moves the mode to Custom.
  const [mode, setMode] = useState(() => flagMode(selected, defaults));
  const [peek, setPeek] = useState(false);
  const [showCommand, setShowCommand] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setPicked(new Set(selected));
    setMode(flagMode(selected, defaults));
    setPeek(false);
  }, [selectedKey]);

  const groups = useMemo(
    () => FLAG_GROUPS
      .map((key) => ({ key, items: catalog.filter((entry) => entry.group === key) }))
      .filter((group) => group.items.length),
    [catalog],
  );

  // The unlock is implied by any experimental flag that is on; it is shown
  // ticked and locked rather than left to the customer to remember.
  const unlockId = UNLOCK_ID;
  const forcedOn = catalog.some((entry) => entry.experimental && entry.available && picked.has(entry.id));
  const isOn = (entry) => entry.available && (picked.has(entry.id) || (entry.id === unlockId && forcedOn));
  const pickedIds = catalog.filter((entry) => picked.has(entry.id)).map((entry) => entry.id);
  const dirty = canEdit && !sameSet(pickedIds, selected);
  const available = catalog.filter((entry) => entry.available).length;
  const onCount = catalog.filter(isOn).length;
  const listOpen = mode === 'custom' || peek;

  function choose(next) {
    if (!canEdit || saving) return;
    setMode(next);
    setPeek(false);
    if (next === 'recommended') setPicked(new Set(defaults));
    if (next === 'off') setPicked(new Set());
  }

  function toggle(entry) {
    if (!canEdit || saving || !entry.available || (entry.id === unlockId && forcedOn)) return;
    const next = new Set(picked);
    if (next.has(entry.id)) next.delete(entry.id); else next.add(entry.id);
    setPicked(next);
    setMode('custom');
    setPeek(false);
  }

  async function save() {
    setSaving(true);
    try {
      await api.patch(`portal/servers/${uuid}/software/jvm`, { flags: pickedIds });
      showToast(tt('jvm.saved'), 'ok');
      await onSaved?.();
    } catch (err) {
      showToast(formatApiError(err) || tt('jvm.failed'), 'error');
    } finally {
      setSaving(false);
    }
  }

  if (!flags?.supported) {
    return html`
      <${SettingRow} id="flags" title=${tt('jvm.flagsTitle')} hint=${tt('jvm.flagsUnsupported')}>
        <div></div>
      <//>
    `;
  }

  const badge = html`<span class="mcsh-pill">${tt('jvm.flagsJava', { java: flags.java_major ?? '?' })}</span>`;
  const modes = [
    ['recommended', tt('jvm.modeRecommended')],
    ['custom', tt('jvm.modeCustom')],
    ['off', tt('jvm.modeOff')],
  ];

  return html`
    <${SettingRow} id="flags" title=${tt('jvm.flagsTitle')} badge=${badge} hint=${tt('jvm.flagsHint')}>
      <div class="mcsh-jvm-flags">
        <div class="mcsh-jvm-flags__head">
          <div class="mcsh-ai-switch" role="radiogroup" aria-label=${tt('jvm.flagsTitle')}>
            ${modes.map(([key, label]) => html`
              <button
                key=${key}
                type="button"
                role="radio"
                aria-checked=${mode === key ? 'true' : 'false'}
                class=${mode === key ? 'mcsh-ai-switch-btn mcsh-ai-switch-btn--on' : 'mcsh-ai-switch-btn'}
                disabled=${!canEdit || saving}
                onClick=${() => choose(key)}
              >${label}</button>
            `)}
          </div>
          <span class="mcsh-jvm-flags__count">${tt('jvm.flagsOn', { count: onCount, total: available })}</span>
        </div>

        ${mode !== 'custom' && html`
          <button type="button" class="mcsh-jvm-link" aria-expanded=${peek ? 'true' : 'false'} onClick=${() => setPeek(!peek)}>
            <${Icon} name=${peek ? 'chevron-up' : 'chevron-down'} size=${14} />
            ${peek ? tt('jvm.hideFlags') : tt('jvm.showFlags')}
          </button>
        `}

        ${listOpen && html`
          <div class="mcsh-jvm-list">
            ${groups.map((group) => html`
              <div class="mcsh-jvm-group" key=${group.key}>
                <div class="mcsh-jvm-group__name">${tt(`jvm.group.${group.key}`)}</div>
                ${group.items.map((entry) => {
                  const on = isOn(entry);
                  const locked = entry.id === unlockId && forcedOn;
                  const reason = unavailableReason(tt, entry, flags.java_major);
                  return html`
                    <label
                      key=${entry.id}
                      class=${`mcsh-jvm-flag${on ? ' is-on' : ''}${entry.available ? '' : ' is-unavailable'}`}
                    >
                      <input
                        type="checkbox"
                        checked=${on}
                        disabled=${!canEdit || saving || !entry.available || locked}
                        onChange=${() => toggle(entry)}
                      />
                      <span class="mcsh-jvm-flag__name">
                        ${tt(`jvm.flagLabel.${entry.id}`)}
                        ${locked && html`<em>${tt('jvm.forced')}</em>`}
                        ${reason && html`<em class="is-reason">${reason}</em>`}
                      </span>
                      <code>${entry.flag}</code>
                    </label>
                  `;
                })}
              </div>
            `)}
          </div>
        `}

        ${dirty && html`<${SaveBar} saving=${saving} onSave=${save} tt=${tt} />`}

        ${effectiveCommand && html`
          <div class="mcsh-jvm-command">
            <button type="button" class="mcsh-jvm-link" aria-expanded=${showCommand ? 'true' : 'false'} onClick=${() => setShowCommand(!showCommand)}>
              <${Icon} name="terminal" size=${14} />
              ${showCommand ? tt('jvm.hideCommand') : tt('jvm.showCommand')}
            </button>
            ${showCommand && html`<code class="mcsh-jvm-command__text">${effectiveCommand}</code>`}
          </div>
        `}
      </div>
    <//>
  `;
}

/**
 * The two Java rows for the General tab's settings list. Rendered inside the
 * list so they share its hairlines with the name and address rows.
 */
export function JavaRows({ uuid, server, jvm }) {
  const tt = useT('server');
  const canEdit = allows(server, 'startup.update');
  const { view, error, loading, reload } = jvm;

  if (loading) {
    // The hint is known before the API answers, so the row keeps its shape
    // and only the control fills in.
    const planMb = Number(server?.memory_mb || server?.memory || 0);
    const hint = String(server?.sleep_policy || '').toLowerCase() === 'free' && planMb
      ? tt('jvm.heapHintFree', { full: formatGb(planMb, currentLanguage()) })
      : tt('jvm.heapHint');
    return html`
      <${SettingRow} id="heap" title=${tt('jvm.heapTitle')} hint=${hint}>
        <div class="mcsh-jvm-skeleton" aria-hidden="true"></div>
      <//>
    `;
  }
  if (error || !view) {
    return html`
      <${SettingRow} id="heap" title=${tt('jvm.heapTitle')} hint=${tt('jvm.loadFailed')} hintTone="is-bad">
        <div></div>
      <//>
    `;
  }
  if (!view.supported) {
    return html`
      <${SettingRow} id="heap" title=${tt('jvm.heapTitle')} hint=${tt('jvm.unsupported')}>
        <div></div>
      <//>
    `;
  }
  return html`
    <${HeapRow} uuid=${uuid} memory=${view.memory} canEdit=${canEdit} onSaved=${reload} />
    <${JavaVersionRow} uuid=${uuid} runtime=${view.runtime} canEdit=${canEdit} onSaved=${reload} />
    <${FlagsRow}
      uuid=${uuid}
      flags=${view.flags}
      canEdit=${canEdit}
      effectiveCommand=${view.effective_command}
      onSaved=${reload}
    />
  `;
}

const RUNNING = new Set(['running', 'online', 'starting']);

/**
 * Safe mode as a settings row: a status pill and the one action that makes
 * sense in that state. Armed for exactly one start (the daemon reporting the
 * process up consumes the flag), so Off, Armed and Running are the three
 * states, the same ones the Datapacks tab's card shows. `status` and
 * `onPower` come from the panel so the start goes through the same path as
 * the sidebar buttons, free-tier wake queue included.
 */
export function SafeModeRow({ uuid, status = '', onPower }) {
  const tt = useT('server');
  const { data: context } = useSoftwareContext(uuid);
  const [busy, setBusy] = useState(false);

  const loadContext = () => reloadSoftwareContext(uuid);

  const safe = context?.safe_mode || null;
  if (!safe || (!safe.supported && !safe.armed && !safe.active)) return null;

  const isRunning = RUNNING.has(String(status || '').toLowerCase());

  async function setMode(enabled) {
    return api.post(`portal/servers/${uuid}/software/safe-mode`, { enabled, start: false });
  }

  async function startInSafeMode() {
    setBusy(true);
    try {
      // Arm, then start through the panel's own power handler so the free-tier
      // wake path and its confirmations still apply.
      await setMode(true);
      if (onPower) await onPower(isRunning ? 'restart' : 'start');
      else showToast(tt('safeMode.armed'), 'ok');
      await loadContext();
    } catch (err) {
      showToast(formatApiError(err) || tt('safeMode.failed'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    try {
      await setMode(false);
      showToast(tt('safeMode.turnedOff'), 'ok');
      await loadContext();
    } catch (err) {
      showToast(formatApiError(err) || tt('safeMode.failed'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function power(signal) {
    setBusy(true);
    try {
      if (onPower) await onPower(signal);
      await loadContext();
    } finally {
      setBusy(false);
    }
  }

  const pill = safe.active
    ? html`<span class="mcsh-pill mcsh-pill--warn">${tt('safeMode.activeTitle')}</span>`
    : safe.armed
      ? html`<span class="mcsh-pill mcsh-pill--accent">${tt('safeMode.armedTitle')}</span>`
      : html`<span class="mcsh-pill">${tt('safeMode.stateOff')}</span>`;

  const hint = safe.active
    ? tt('safeMode.activeDesc')
    : safe.armed
      ? tt('safeMode.armedDesc', { flag: safe.flag || '--safeMode' })
      : safe.supported
        ? tt('safeMode.rowHint')
        : safe.unsupported_reason || tt('safeMode.rowHint');

  return html`
    <${SettingRow} id="safe-mode" title=${tt('safeMode.rowTitle')} badge=${pill} hint=${hint}>
      <div class="mcsh-jvm-safe">
        ${safe.active && html`
          <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${busy || !onPower} onClick=${() => power('restart')}>
            ${busy ? tt('addons.working') : tt('safeMode.restartNormally')}
          </button>
        `}
        ${safe.armed && !safe.active && html`
          <button
            type="button"
            class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
            disabled=${busy || !onPower}
            onClick=${() => power(isRunning ? 'restart' : 'start')}
          >
            ${busy ? tt('addons.working') : isRunning ? tt('safeMode.restartNow') : tt('safeMode.startNow')}
          </button>
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy} onClick=${turnOff}>
            ${tt('safeMode.turnOff')}
          </button>
        `}
        ${!safe.armed && !safe.active && html`
          <button
            type="button"
            class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
            disabled=${busy || !safe.supported}
            onClick=${startInSafeMode}
          >
            <${Icon} name="shield" size=${14} />
            ${busy ? tt('safeMode.starting') : isRunning ? tt('safeMode.restart') : tt('safeMode.start')}
          </button>
        `}
      </div>
    <//>
  `;
}
