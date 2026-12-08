/**
 * Schedules tab (cron pipelines for this server) and the manage page.
 *
 * Free servers get the dedicated upgrade page (`schedules.freeTitle`), not
 * the empty list. Paid servers get header + Refresh + Create, cards with
 * cron / next / last / run-when, and Manage / edit / delete. Copy is
 * `server.schedules.*` and `server.scheduleDetail.*`. Cron field labels
 * and the cheatsheet are hardcoded: the live panel has no locale keys for
 * them.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { upgradeHref } from '../lib/upgrade-intent.js';
import { navigate } from '../router.js';
import { dateTime } from '../lib/format.js';
import { isFreeServer } from '../lib/server-power.js';
import { OverlayClose, leavingClass, useOverlay } from '../components/presence.js';
import { Portal } from '../components/portal.js';
import { Field } from '../components/ui.js';
import { UnlockWithBoosts, findEntitlement } from '../components/entitlement-lock.js';
import { useResource, warm } from '../lib/panel-resource.js';
import { useGlide } from '../lib/panel-glide.js';
import { Select } from '../components/select.js';
import { allows } from '../lib/subusers.js';
import {
  asRunList,
  asScheduleList,
  browserTimezone,
  canonicalTimezone,
  canCreateSchedule,
  canDeleteSchedule,
  canUpdateSchedule,
  cronProblem,
  cronString,
  describeCron,
  failedStep,
  loadTimezones,
  presentSchedule,
  runSeconds,
  scheduleRef,
  taskPayloadForApi,
  taskPayloadText,
  taskProblem,
  timezoneOptions,
} from '../lib/schedules.js';

const html = htm.bind(h);

/** What the Schedules tab and a schedule's page read: the list, which holds each schedule's tasks. */
export const schedulesKey = (uuid) => `${uuid}:schedules`;
export const loadSchedules = (uuid) => api.get(`portal/servers/${uuid}/schedules`).then(asScheduleList);

/** Read the list ahead of the tab, so the first visit finds it. */
export function warmSchedules(uuid) {
  return warm(schedulesKey(uuid), () => loadSchedules(uuid));
}

const ICON_TONE = {
  busy: 'mcsh-sch-icon--busy',
  ok: 'mcsh-sch-icon--ok',
  off: 'mcsh-sch-icon--off',
};

const PILL_TONE = {
  ok: 'mcsh-sch-pill--ok',
  off: 'mcsh-sch-pill--off',
  busy: 'mcsh-sch-pill--busy',
  bad: 'mcsh-sch-pill--bad',
};

function SchedulesHead({ tt, actions }) {
  return html`
    <div class="mcsh-sch-head">
      <div class="mcsh-sch-head-copy">
        <span class="mcsh-sch-mark"><${Icon} name="clock" size=${20} /></span>
        <div>
          <h1 class="mcsh-h4">${tt('schedules.title')}</h1>
          <p class="mcsh-muted mcsh-sm">${tt('schedules.subtitle')}</p>
        </div>
      </div>
      ${actions}
    </div>
  `;
}

function FreeSchedules({ tt, uuid, server }) {
  return html`
    <div class="mcsh-sch mcsh-sch-free">
      <${SchedulesHead} tt=${tt} />
      <div class="mcsh-sch-free-card">
        <${Icon} name="clock" size=${64} class="mcsh-sch-free-icon" />
        <h3>${tt('schedules.freeTitle')}</h3>
        <p>${tt('schedules.freeDesc')}</p>
        <div class="mcsh-row mcsh-row--wrap mcsh-row--center">
          <a class="mcsh-btn mcsh-btn-accent" href=${upgradeHref(uuid)} onClick=${go(upgradeHref(uuid))}>
            ${tt('schedules.viewPlans')}
          </a>
          <${UnlockWithBoosts} server=${server} entitlement=${findEntitlement(server, 'schedules')} size="md" />
        </div>
      </div>
    </div>
  `;
}

function SchModal({ title, wide, busy, onClose, children, footer }) {
  const { leaving, close } = useOverlay(onClose, { busy });
  return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${close}>
    <div
      class=${leavingClass('mcsh-sch-modal-scrim', leaving)}
      onClick=${(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        class=${wide ? 'mcsh-sch-modal mcsh-sch-modal--wide' : 'mcsh-sch-modal'}
        role="dialog"
        aria-modal="true"
        aria-label=${title}
      >
        <div class="mcsh-sch-modal-head">
          <h2 class="mcsh-sch-modal-title">${title}</h2>
          <button
            type="button"
            class="mcsh-sch-modal-close"
            onClick=${close}
            disabled=${busy}
            aria-label=${title}
          >
            <${Icon} name="x" size=${20} />
          </button>
        </div>
        <div class="mcsh-sch-modal-body">${children}</div>
        ${footer && html`<div class="mcsh-sch-modal-foot">${footer}</div>`}
      </div>
    </div>
    <//>
    <//>
  `;
}

function CronField({ label, value, onInput, disabled }) {
  return html`
    <div class="mcsh-sch-cron-field">
      <label class="mcsh-sch-cron-label">${label}</label>
      <input
        class="mcsh-input mcsh-sch-cron-input"
        maxlength="20"
        value=${value}
        placeholder="*"
        disabled=${disabled}
        onInput=${(e) => onInput(e.target.value)}
      />
    </div>
  `;
}

function ScheduleFormModal({ tt, schedule, busy, error, onClose, onSubmit }) {
  const editing = Boolean(schedule);
  const [name, setName] = useState(schedule?.name || '');
  const [minute, setMinute] = useState(schedule?.cron_minute || '*/5');
  const [hour, setHour] = useState(schedule?.cron_hour || '*');
  const [dayOfMonth, setDayOfMonth] = useState(schedule?.cron_day_of_month || '*');
  const [month, setMonth] = useState(schedule?.cron_month || '*');
  const [dayOfWeek, setDayOfWeek] = useState(schedule?.cron_day_of_week || '*');
  const [onlyWhenOnline, setOnlyWhenOnline] = useState(Boolean(schedule?.only_when_online));
  const [isActive, setIsActive] = useState(schedule ? schedule.is_active !== false : true);
  const [catchUp, setCatchUp] = useState(schedule ? schedule.catch_up !== false : true);
  const [sheet, setSheet] = useState(false);
  // The zones the API will accept, which is not the list the browser knows.
  // Until it arrives the picker holds the schedule's own value, so an edit
  // never shows an empty select or silently changes the zone.
  const [catalog, setCatalog] = useState(null);
  const [timezone, setTimezone] = useState(schedule?.timezone || '');
  useEffect(() => {
    let alive = true;
    loadTimezones().then((data) => {
      if (!alive) return;
      setCatalog(data);
      setTimezone((current) => canonicalTimezone(current, data) || browserTimezone(data));
    });
    return () => { alive = false; };
  }, []);
  const zones = timezoneOptions(timezone, catalog);
  const problem = cronProblem({ minute, hour, dayOfMonth, month, dayOfWeek });

  const title = editing ? tt('schedules.editTitle') : tt('schedules.createTitle');
  const saveLabel = busy ? tt('scheduleForm.saving') : editing ? tt('scheduleForm.updateSchedule') : tt('scheduleForm.createSchedule');

  return html`
    <${SchModal}
      title=${title}
      wide=${true}
      busy=${busy}
      onClose=${onClose}
      footer=${html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${onClose}>
          ${tt('schedules.cancel')}
        </button>
        <button
          type="submit"
          form="mcsh-sch-form"
          class="mcsh-btn mcsh-btn-accent"
          disabled=${busy || !name.trim() || Boolean(problem)}
        >
          ${saveLabel}
        </button>
      `}
    >
      ${error && html`<p class="mcsh-sch-form-error">${error}</p>`}
      <form
        id="mcsh-sch-form"
        onSubmit=${(e) => {
          e.preventDefault();
          if (problem) return;
          onSubmit({
            name: name.trim(),
            cron_minute: minute.trim() || '*',
            cron_hour: hour.trim() || '*',
            cron_day_of_month: dayOfMonth.trim() || '*',
            cron_month: month.trim() || '*',
            cron_day_of_week: dayOfWeek.trim() || '*',
            is_active: isActive,
            only_when_online: onlyWhenOnline,
            catch_up: catchUp,
            timezone,
            revision: schedule?.revision,
          });
        }}
      >
        <${Field} label=${tt('scheduleForm.scheduleName')} hint=${tt('scheduleForm.scheduleNameHint')}>
          <input
            class="mcsh-input"
            maxlength="120"
            value=${name}
            placeholder=${tt('scheduleForm.namePlaceholder')}
            required=${true}
            disabled=${busy}
            onInput=${(e) => setName(e.target.value)}
          />
        <//>
        <div class="mcsh-sch-cron">
          <${CronField} label=${tt('scheduleForm.minute')} value=${minute} disabled=${busy} onInput=${setMinute} />
          <${CronField} label=${tt('scheduleForm.hour')} value=${hour} disabled=${busy} onInput=${setHour} />
          <${CronField} label=${tt('scheduleForm.dayOfMonth')} value=${dayOfMonth} disabled=${busy} onInput=${setDayOfMonth} />
          <${CronField} label=${tt('scheduleForm.month')} value=${month} disabled=${busy} onInput=${setMonth} />
          <${CronField} label=${tt('scheduleForm.dayOfWeek')} value=${dayOfWeek} disabled=${busy} onInput=${setDayOfWeek} />
        </div>
        <p class="mcsh-sch-cron-hint">
          ${tt('scheduleForm.cronHelp')}
        </p>
        ${problem && html`<p class="mcsh-sch-form-error" role="alert">${tt(`schedules.${problem}`)}</p>`}
        <button
          type="button"
          class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-sch-sheet-toggle"
          onClick=${() => setSheet(!sheet)}
        >
          ${sheet ? tt('scheduleForm.hideCheatsheet') : tt('scheduleForm.showCheatsheet')}
        </button>
        ${sheet
          && html`
            <div class="mcsh-sch-sheet">
              <h4>${tt('scheduleForm.cronCheatsheet')}</h4>
              <div class="mcsh-sch-sheet-grid">
                <div><code>*</code> - ${tt('scheduleForm.anyValue')}</div>
                <div><code>*/5</code> - ${tt('scheduleForm.every5Units')}</div>
                <div><code>1,3,5</code> - ${tt('scheduleForm.specificValues')}</div>
                <div><code>1-5</code> - ${tt('scheduleForm.rangeOfValues')}</div>
              </div>
              <p class="mcsh-sch-sheet-title">${tt('scheduleForm.examples')}</p>
              <div class="mcsh-sch-sheet-examples">
                <div><code>0 3 * * *</code> - ${tt('scheduleForm.dailyAt3')}</div>
                <div><code>*/5 * * * *</code> - ${tt('scheduleForm.every5Minutes')}</div>
                <div><code>0 */6 * * *</code> - ${tt('scheduleForm.every6Hours')}</div>
                <div><code>0 12 * * 1</code> - ${tt('scheduleForm.everyMondayAtNoon')}</div>
              </div>
            </div>
          `}
        <label class="mcsh-sch-check">
          <input
            type="checkbox"
            checked=${onlyWhenOnline}
            disabled=${busy}
            onChange=${(e) => setOnlyWhenOnline(e.target.checked)}
          />
          <span>
            <span class="mcsh-sch-check-title">${tt('scheduleForm.onlyWhenOnline')}</span>
            <span class="mcsh-sch-check-hint">${tt('scheduleForm.onlyWhenOnlineHint')}</span>
          </span>
        </label>
        <label class="mcsh-sch-check">
          <input
            type="checkbox"
            checked=${isActive}
            disabled=${busy}
            onChange=${(e) => setIsActive(e.target.checked)}
          />
          <span>
            <span class="mcsh-sch-check-title">${tt('scheduleForm.enabled')}</span>
            <span class="mcsh-sch-check-hint">${tt('scheduleForm.enabledHint')}</span>
          </span>
        </label>
        <${Field} label=${tt('schedules.timezone')}>
          <${Select}
            value=${timezone}
            disabled=${busy}
            options=${zones}
            onChange=${setTimezone}
          />
        <//>
        <label class="mcsh-sch-check">
          <input
            type="checkbox"
            checked=${catchUp}
            disabled=${busy}
            onChange=${(e) => setCatchUp(e.target.checked)}
          />
          <span>
            <span class="mcsh-sch-check-title">${tt('schedules.catchUp')}</span>
            <span class="mcsh-sch-check-hint">${tt('schedules.catchUpHint')}</span>
          </span>
        </label>
      </form>
    <//>
  `;
}

function DeleteScheduleModal({ tt, row, busy, error, onClose, onConfirm }) {
  return html`
    <${SchModal}
      title=${tt('schedules.deleteTitle')}
      busy=${busy}
      onClose=${onClose}
      footer=${html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${onClose}>
          ${tt('schedules.cancel')}
        </button>
        <button type="button" class="mcsh-btn mcsh-btn-danger" disabled=${busy} onClick=${onConfirm}>
          ${tt('schedules.deleteBtn')}
        </button>
      `}
    >
      ${error && html`<p class="mcsh-sch-form-error">${error}</p>`}
      <p class="mcsh-sch-delete-copy">${tt('schedules.deleteConfirm', { name: row?.name || '' })}</p>
    <//>
  `;
}

function ScheduleCard({ row, server, uuid, tt, busy, onEdit, onDelete, onRun, onToggle }) {
  const tone = row.is_processing ? 'busy' : row.is_active ? 'ok' : 'off';
  const iconName = row.is_processing ? 'loader' : row.is_active ? 'check' : 'clock';
  const count = row.tasks.length;
  const manage = `/servers/${uuid}/schedules/${scheduleRef(row)}`;
  return html`
    <article class="mcsh-sch-card">
      <div class="mcsh-sch-card-main">
        <span class=${`mcsh-sch-icon ${ICON_TONE[tone]}`}>
          <${Icon} name=${iconName} size=${24} class=${row.is_processing ? 'mcsh-sch-spin' : ''} />
        </span>
        <div class="mcsh-sch-body">
          <div class="mcsh-sch-name-row">
            <h3 class="mcsh-sch-name">${row.name}</h3>
            <span class=${`mcsh-sch-pill ${row.is_active ? PILL_TONE.ok : PILL_TONE.off}`}>
              ${row.is_active ? tt('schedules.active') : tt('schedules.inactive')}
            </span>
            ${row.is_processing
              && html`
                <span class=${`mcsh-sch-pill ${PILL_TONE.busy}`}>${tt('schedules.processing')}</span>
              `}
            ${row.last_run_failed
              && html`
                <span class=${`mcsh-sch-pill ${PILL_TONE.off}`}>${tt('schedules.lastRunFailed')}</span>
              `}
          </div>
          <div class="mcsh-sch-meta">
            <div class="mcsh-sch-field">
              <p class="mcsh-sch-label">${tt('schedules.cronExpression')}</p>
              <p class="mcsh-sch-value mcsh-sch-value--mono">${cronString(row)}</p>
            </div>
            <div class="mcsh-sch-field">
              <p class="mcsh-sch-label">${tt('schedules.timezone')}</p>
              <p class="mcsh-sch-value">${row.timezone || 'UTC'}</p>
            </div>
            ${row.next_run_at
              && html`
                <div class="mcsh-sch-field">
                  <p class="mcsh-sch-label">${tt('schedules.nextRun')}</p>
                  <p class="mcsh-sch-value">${dateTime(row.next_run_at)}</p>
                </div>
              `}
            ${row.last_run_at
              && html`
                <div class="mcsh-sch-field">
                  <p class="mcsh-sch-label">${tt('schedules.lastRun')}</p>
                  <p class="mcsh-sch-value mcsh-sch-value--quiet">${dateTime(row.last_run_at)}</p>
                </div>
              `}
            <div class="mcsh-sch-field">
              <p class="mcsh-sch-label">${tt('schedules.runWhen')}</p>
              <p class="mcsh-sch-value">
                ${row.only_when_online ? tt('schedules.onlyWhenOnline') : tt('schedules.always')}
              </p>
            </div>
          </div>
          ${count > 0
            && html`
              <p class="mcsh-sch-tasks">
                ${tt('schedules.tasksConfigured', { count })}
              </p>
            `}
          ${row.last_run_failed && row.last_failure_message
            && html`<p class="mcsh-sch-form-error">${row.last_failure_message}</p>`}
          ${row.is_processing
            && html`<p class="mcsh-sch-running">${tt('schedules.editsApplyNextRun')}</p>`}
        </div>
      </div>
      <div class="mcsh-sch-card-actions">
        <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-sch-manage" href=${manage} onClick=${go(manage)}>
          <${Icon} name="settings" size=${16} />
          <span class="mcsh-sch-manage-label">${tt('schedules.manage')}</span>
        </a>
        ${canUpdateSchedule(server)
          && html`
            <button
              type="button"
              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
              disabled=${busy || row.is_processing}
              onClick=${() => onRun(row)}
            >
              ${tt('schedules.runNow')}
            </button>
            <button
              type="button"
              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
              disabled=${busy}
              onClick=${() => onToggle(row)}
            >
              ${row.is_active ? tt('schedules.pause') : tt('schedules.resume')}
            </button>
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-sch-edit" onClick=${() => onEdit(row)}>
              <${Icon} name="pencil" size=${16} />
            </button>
          `}
        ${canDeleteSchedule(server)
          && html`
            <button
              type="button"
              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-sch-delete"
              onClick=${() => onDelete(row)}
            >
              <${Icon} name="trash" size=${16} />
            </button>
          `}
      </div>
    </article>
  `;
}

export function SchedulesTab({ uuid, server, scheduleId }) {
  const tt = useT('server');
  const tc = useT('common');
  const [modal, setModal] = useState(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [actionError, setActionError] = useState('');
  const inflight = useRef(new Set());

  // A tab seen before draws its last list at once and asks again behind it.
  // A free server whose plan withholds schedules has none and is never asked.
  // Boosts can lift that: the entitlement then allows them.
  const onFreePlan = isFreeServer(server);
  const free = onFreePlan && findEntitlement(server, 'schedules')?.allowed !== true;
  const found = useResource(
    free ? `${schedulesKey(uuid)}:free` : schedulesKey(uuid),
    () => (free ? Promise.resolve([]) : loadSchedules(uuid)),
    { words: (err) => formatApiError(err) || '' },
  );
  // A failed read keeps the last list on screen; the error stands in for one only when there is none.
  const loadError = (found.data == null ? found.error : '') || actionError;
  const items = found.data ?? (found.error ? [] : null);
  const reloadRef = useRef(found.reload);
  reloadRef.current = found.reload;
  const reload = () => {
    setActionError('');
    return reloadRef.current();
  };

  useEffect(() => {
    const onWake = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      reloadRef.current();
    };
    const onStorage = (e) => {
      if (e.key !== '_mcsh_at') return;
      if (!e.newValue) {
        found.setData([]);
        return;
      }
      reloadRef.current();
    };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    window.addEventListener('storage', onStorage);
    return () => {
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
      window.removeEventListener('storage', onStorage);
    };
  }, [uuid]);

  const processing = Array.isArray(items) && items.some((r) => r.is_processing);
  useEffect(() => {
    if (!processing) return undefined;
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      reloadRef.current();
    }, 4000);
    return () => clearInterval(id);
  }, [processing]);

  useEffect(() => {
    if (!modal) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && !busy) closeModal();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal, busy]);

  function closeModal() {
    setModal(null);
    setFormError('');
    setBusy(false);
  }

  async function submitSchedule(body) {
    setBusy(true);
    setFormError('');
    try {
      if (modal?.type === 'edit' && modal.row) {
        await api.put(`portal/servers/${uuid}/schedules/${scheduleRef(modal.row)}`, body);
      } else {
        await api.post(`portal/servers/${uuid}/schedules`, body);
      }
      closeModal();
      reload();
    } catch (err) {
      setFormError(formatApiError(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitDelete(row) {
    setBusy(true);
    setFormError('');
    try {
      await api.delete(`portal/servers/${uuid}/schedules/${scheduleRef(row)}`);
      closeModal();
      // Managing the one that just went: back to the list, or the tab would
      // sit on a schedule that no longer exists.
      if (scheduleId && scheduleRef(row) === scheduleId) {
        const list = `/servers/${uuid}?tab=schedules`;
        navigate(list);
      }
      reload();
    } catch (err) {
      setFormError(formatApiError(err));
    } finally {
      setBusy(false);
    }
  }

  async function runNow(row) {
    const ref = scheduleRef(row);
    if (!ref || inflight.current.has(ref) || row.is_processing) return;
    inflight.current.add(ref);
    setBusy(true);
    try {
      await api.post(`portal/servers/${uuid}/schedules/${ref}/execute`, {
        revision: row.revision,
      });
      reload();
    } catch (err) {
      setActionError(formatApiError(err));
    } finally {
      inflight.current.delete(ref);
      setBusy(false);
    }
  }

  async function toggleActive(row) {
    const ref = scheduleRef(row);
    if (!ref || inflight.current.has(ref)) return;
    inflight.current.add(ref);
    setBusy(true);
    try {
      await api.put(`portal/servers/${uuid}/schedules/${ref}`, {
        is_active: !row.is_active,
        revision: row.revision,
      });
      reload();
    } catch (err) {
      setActionError(formatApiError(err));
    } finally {
      inflight.current.delete(ref);
      setBusy(false);
    }
  }

  if (!server) {
    return html`<div class="mcsh-sch"><div class="mcsh-skel mcsh-sch-skel" aria-hidden="true"></div></div>`;
  }

  if (free) {
    return html`<${FreeSchedules} tt=${tt} uuid=${uuid} server=${server} />`;
  }

  const canCreate = canCreateSchedule(server);
  const loading = items === null;
  const empty = !loading && !loadError && items.length === 0;

  const openEdit = (row) => {
    setFormError('');
    setModal({ type: 'edit', row });
  };
  const openDelete = (row) => {
    setFormError('');
    setModal({ type: 'delete', row });
  };

  // The schedule named in the path, out of the list already loaded: one fetch
  // and one reload path, so the two views cannot disagree about a run in
  // flight. Its modals are the tab's, so editing reads the same form as
  // editing from a card.
  if (scheduleId) {
    const managed = (items || []).find((row) => scheduleRef(row) === scheduleId) || null;
    return html`
      <${ScheduleManage}
        tt=${tt}
        uuid=${uuid}
        server=${server}
        scheduleId=${scheduleId}
        schedule=${managed}
        loading=${loading}
        busy=${busy}
        onChanged=${reload}
        onRun=${runNow}
        onToggle=${toggleActive}
        onEdit=${openEdit}
        onDelete=${openDelete}
      />
      ${(modal?.type === 'create' || modal?.type === 'edit')
        && html`
          <${ScheduleFormModal}
            tt=${tt}
            schedule=${modal.type === 'edit' ? modal.row : null}
            busy=${busy}
            error=${formError}
            onClose=${closeModal}
            onSubmit=${submitSchedule}
          />
        `}
      ${modal?.type === 'delete'
        && html`
          <${DeleteScheduleModal}
            tt=${tt}
            row=${modal.row}
            busy=${busy}
            error=${formError}
            onClose=${closeModal}
            onConfirm=${() => submitDelete(modal.row)}
          />
        `}
    `;
  }

  const actions = html`
    <div class="mcsh-sch-actions">
      <button
        type="button"
        class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-sch-refresh"
        disabled=${loading}
        onClick=${reload}
      >
        <${Icon} name="refresh-cw" size=${16} class=${loading ? 'mcsh-sch-spin' : ''} />
        ${tt('schedules.refresh')}
      </button>
      ${canCreate
        && html`
          <button
            type="button"
            class="mcsh-btn mcsh-btn-accent mcsh-btn--sm mcsh-sch-create"
            onClick=${() => {
              setFormError('');
              setModal({ type: 'create' });
            }}
          >
            <${Icon} name="plus" size=${16} />
            ${tt('schedules.createSchedule')}
          </button>
        `}
    </div>
  `;

  return html`
    <div class="mcsh-sch">
      <${SchedulesHead} tt=${tt} actions=${actions} />
      ${onFreePlan
        && html`<p class="mcsh-muted mcsh-sm" data-source="boost">${tc('boostUnlock.schedulesOnlineOnly')}</p>`}
      ${loadError
        && html`
          <p class="mcsh-sch-error">
            ${loadError}
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${reload}>
              ${tt('schedules.refresh')}
            </button>
          </p>
        `}
      ${loading && html`<div class="mcsh-sch-list" aria-busy="true"><div class="mcsh-skel mcsh-sch-skel" aria-hidden="true"></div></div>`}
      ${empty
        && html`
          <div class="mcsh-sch-empty">
            <${Icon} name="clock" size=${64} class="mcsh-sch-empty-icon" />
            <h3>${tt('schedules.noSchedules')}</h3>
            <p>${tt('schedules.noSchedulesDesc')}</p>
            ${canCreate
              && html`
                <button
                  type="button"
                  class="mcsh-btn mcsh-btn-accent mcsh-sch-create"
                  onClick=${() => {
                    setFormError('');
                    setModal({ type: 'create' });
                  }}
                >
                  <${Icon} name="plus" size=${16} />
                  ${tt('schedules.createFirstSchedule')}
                </button>
              `}
          </div>
        `}
      ${!loading && items && items.length > 0
        && html`
          <div class="mcsh-sch-list">
            ${items.map(
              (row) => html`
                <${ScheduleCard}
                  key=${scheduleRef(row)}
                  row=${row}
                  server=${server}
                  uuid=${uuid}
                  tt=${tt}
                  busy=${busy}
                  onRun=${runNow}
                  onToggle=${toggleActive}
                  onEdit=${openEdit}
                  onDelete=${openDelete}
                />
              `,
            )}
          </div>
        `}
      ${(modal?.type === 'create' || modal?.type === 'edit')
        && html`
          <${ScheduleFormModal}
            tt=${tt}
            schedule=${modal.type === 'edit' ? modal.row : null}
            busy=${busy}
            error=${formError}
            onClose=${closeModal}
            onSubmit=${submitSchedule}
          />
        `}
      ${modal?.type === 'delete'
        && html`
          <${DeleteScheduleModal}
            tt=${tt}
            row=${modal.row}
            busy=${busy}
            error=${formError}
            onClose=${closeModal}
            onConfirm=${() => submitDelete(modal.row)}
          />
        `}
    </div>
  `;
}

function actionIcon(action) {
  if (action === 'power') return 'power';
  if (action === 'backup') return 'archive';
  if (action === 'snapshot') return 'hard-drive';
  return 'terminal';
}

function actionLabel(action, tt) {
  if (action === 'command') return tt('scheduleDetail.sendCommand');
  if (action === 'power') return tt('scheduleDetail.powerAction');
  if (action === 'backup') return tt('scheduleDetail.createBackup');
  if (action === 'snapshot') return tt('scheduleDetail.createSnapshot');
  return action;
}

/**
 * The key a step needs, which is the key its action needs by hand: the API
 * refuses a step the viewer could not run themselves, so a subuser with only
 * `schedule.update` cannot put a console command on a timer. Kill rides the
 * stop key, as on /power.
 */
const SIGNAL_PERMISSION = {
  start: 'control.start',
  stop: 'control.stop',
  restart: 'control.restart',
  kill: 'control.stop',
};

const KIND_PERMISSION = {
  command: 'control.console',
  snapshot: 'snapshot.create',
  backup: 'backup.create',
};

function stepKindAllowed(server, kind) {
  if (kind === 'power') return Object.values(SIGNAL_PERMISSION).some((perm) => allows(server, perm));
  return allows(server, KIND_PERMISSION[kind] || '');
}

function TaskFormModal({ tt, task, server = null, busy, error, onClose, onSubmit }) {
  const editing = Boolean(task);
  // A new step opens on the first kind this viewer may schedule; a step
  // being edited keeps its kind so the form still describes what is there.
  const [action, setAction] = useState(
    task?.action || ['command', 'power', 'snapshot'].find((kind) => stepKindAllowed(server, kind)) || 'command',
  );
  const [payload, setPayload] = useState(task ? taskPayloadText(task) : '');
  const [offset, setOffset] = useState(task ? String(task.time_offset || 0) : '0');
  const [continueOnFailure, setContinueOnFailure] = useState(Boolean(task?.continue_on_failure));
  const problem = taskProblem(action, payload);
  // Each kind of step asks for different fields, and a form cannot hold a
  // slot for all of them: what sits below the kinds slides to its new place.
  useGlide({ root: '.mcsh-sch-modal' });

  const title = editing ? tt('scheduleDetail.editTask') : tt('scheduleDetail.newTask');
  const saveLabel = busy
    ? tt('scheduleDetail.saving')
    : editing
      ? tt('scheduleDetail.saveChanges')
      : tt('scheduleDetail.createTask');

  // Backups were replaced by snapshots: new tasks cannot pick one, and the
  // customer routers refuse it. A task that already says `backup` keeps its
  // chip so the pipeline it belongs to still reads correctly.
  const kinds = [
    { value: 'command', icon: 'terminal', label: tt('scheduleDetail.command') },
    { value: 'power', icon: 'power', label: tt('scheduleDetail.power') },
    { value: 'snapshot', icon: 'hard-drive', label: tt('scheduleDetail.snapshot') },
    ...(action === 'backup'
      ? [{ value: 'backup', icon: 'archive', label: tt('scheduleDetail.backup') }]
      : []),
  ].filter((kind) => kind.value === action || stepKindAllowed(server, kind.value));
  const signals = [
    { value: 'start', label: tt('scheduleDetail.start') },
    { value: 'stop', label: tt('scheduleDetail.stop') },
    { value: 'restart', label: tt('scheduleDetail.restart') },
    { value: 'kill', label: tt('scheduleDetail.kill') },
  ].filter((signal) => signal.value === payload || allows(server, SIGNAL_PERMISSION[signal.value]));

  return html`
    <${SchModal}
      title=${title}
      wide=${true}
      busy=${busy}
      onClose=${onClose}
      footer=${html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${onClose}>
          ${tt('scheduleDetail.cancel')}
        </button>
        <button
          type="button"
          class="mcsh-btn mcsh-btn-accent"
          disabled=${busy || Boolean(problem)}
          onClick=${() => {
            if (problem) return;
            onSubmit({
              action,
              payload: taskPayloadForApi(action, payload),
              time_offset: Number.parseInt(offset, 10) || 0,
              continue_on_failure: continueOnFailure,
            });
          }}
        >
          ${saveLabel}
        </button>
      `}
    >
      ${error && html`<p class="mcsh-sch-form-error">${error}</p>`}
      ${!error && problem && html`<p class="mcsh-sch-form-hint" role="status">${tt(`scheduleDetail.${problem}`)}</p>`}
      <${Field} label=${tt('scheduleDetail.actionType')}>
        <div class="mcsh-schd-kinds">
          ${kinds.map(
            (kind) => html`
              <button
                type="button"
                class=${action === kind.value ? 'mcsh-schd-kind mcsh-schd-kind--on' : 'mcsh-schd-kind'}
                onClick=${() => {
                  setAction(kind.value);
                  setPayload('');
                }}
              >
                <${Icon} name=${kind.icon} size=${20} />
                <span>${kind.label}</span>
              </button>
            `,
          )}
        </div>
      <//>
      ${action === 'command'
        && html`
          <${Field} label=${tt('scheduleDetail.command')}>
            <input
              class="mcsh-input mcsh-sch-mono"
              maxlength="1000"
              value=${payload}
              placeholder="say Hello world"
              disabled=${busy}
              onInput=${(e) => setPayload(e.target.value)}
            />
          <//>
        `}
      ${action === 'power'
        && html`
          <${Field} label=${tt('scheduleDetail.powerAction')}>
            <${Select}
              value=${payload}
              disabled=${busy}
              options=${[
                { value: '', label: tt('scheduleDetail.selectAction') },
                ...signals,
              ]}
              onChange=${setPayload}
            />
          <//>
        `}
      ${(action === 'backup' || action === 'snapshot')
        && html`
          <${Field} label=${tt('scheduleDetail.ignoredFiles')} hint=${tt('scheduleDetail.optional')}>
            <textarea
              class="mcsh-textarea mcsh-sch-mono"
              rows="3"
              maxlength="4000"
              value=${payload}
              placeholder=${'*.log\ntemp/'}
              disabled=${busy}
              onInput=${(e) => setPayload(e.target.value)}
            ></textarea>
          <//>
        `}
      ${action === 'snapshot'
        && html`<p class="mcsh-sch-check-hint mcsh-schd-kind-hint">${tt('scheduleDetail.snapshotHint')}</p>`}
      <div class="mcsh-schd-options">
        <${Field} label=${tt('scheduleDetail.timeOffset')}>
          <input
            class="mcsh-input"
            type="number"
            min="0"
            max="86400"
            value=${offset}
            disabled=${busy}
            onInput=${(e) => setOffset(e.target.value)}
          />
        <//>
        <${Field} label=${tt('scheduleDetail.options')}>
          <label class="mcsh-sch-check mcsh-sch-check--tight">
            <input
              type="checkbox"
              checked=${continueOnFailure}
              disabled=${busy}
              onChange=${(e) => setContinueOnFailure(e.target.checked)}
            />
            <span class="mcsh-sch-check-title">${tt('scheduleDetail.continueOnFailure')}</span>
          </label>
        <//>
      </div>
    <//>
  `;
}

function DeleteTaskModal({ tt, busy, error, onClose, onConfirm }) {
  return html`
    <${SchModal}
      title=${tt('scheduleDetail.deleteTask')}
      busy=${busy}
      onClose=${onClose}
      footer=${html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${onClose}>
          ${tt('scheduleDetail.cancel')}
        </button>
        <button type="button" class="mcsh-btn mcsh-btn-danger" disabled=${busy} onClick=${onConfirm}>
          ${tt('scheduleDetail.delete')}
        </button>
      `}
    >
      ${error && html`<p class="mcsh-sch-form-error">${error}</p>`}
      <p class="mcsh-sch-delete-copy">${tt('scheduleDetail.deleteTaskConfirm')}</p>
    <//>
  `;
}

//: Runs listed on the manage page. The API keeps twenty per schedule.
const RUNS_SHOWN = 10;

const RUN_PILL = {
  completed: PILL_TONE.ok,
  running: PILL_TONE.busy,
  queued: PILL_TONE.busy,
  failed: 'mcsh-sch-pill--bad',
  reaped: 'mcsh-sch-pill--bad',
  skipped: PILL_TONE.off,
  cancelled: PILL_TONE.off,
};

function runStatusKey(status) {
  const known = ['completed', 'failed', 'skipped', 'cancelled', 'reaped', 'running', 'queued'];
  return known.includes(status) ? status : 'queued';
}

function stepMark(status) {
  if (status === 'completed') return 'check';
  if (status === 'failed') return 'x';
  if (status === 'running') return 'loader';
  return 'clock';
}

/**
 * The last runs of this schedule, newest first, each with its steps.
 *
 * "Last run failed" on the card says *that*; this says *what*: which step,
 * with the daemon's own words, and whether the runs before were fine.
 */
function RecentRuns({ tt, runs, failed }) {
  return html`
    <div class="mcsh-schd-runs">
      ${failed && html`<p class="mcsh-muted">${tt('scheduleDetail.runsLoadFailed')}</p>`}
      ${!failed && runs === null && html`<div class="mcsh-skel mcsh-schd-runs-skel" aria-hidden="true"></div>`}
      ${!failed && runs && runs.length === 0 && html`
        <div class="mcsh-sch-empty mcsh-sch-empty--slim">
          <p>${tt('scheduleDetail.noRuns')}</p>
        </div>
      `}
      ${!failed && runs && runs.length > 0 && html`
        <div class="mcsh-schd-list">
          ${runs.map((run) => {
            const status = runStatusKey(run.status);
            const stopped = failedStep(run);
            // A skipped or cancelled run did no work; its duration is noise.
            const seconds = ['completed', 'failed', 'reaped'].includes(status) ? runSeconds(run) : null;
            return html`
              <article class=${`mcsh-schd-run mcsh-schd-run--${status}`} key=${run.uuid}>
                <div class="mcsh-schd-run-head">
                  <span class=${`mcsh-sch-pill ${RUN_PILL[status] || PILL_TONE.off}`}>
                    ${tt(`scheduleDetail.run_${status}`)}
                  </span>
                  <span class="mcsh-schd-run-when">${dateTime(run.started_at || run.created_at)}</span>
                  <span class="mcsh-schd-task-meta">
                    <span>${run.trigger === 'manual' ? tt('scheduleDetail.triggerManual') : tt('scheduleDetail.triggerCron')}</span>
                    ${seconds !== null && html`<span>${tt('scheduleDetail.took', { duration: seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s` })}</span>`}
                  </span>
                </div>
                ${stopped && html`
                  <p class="mcsh-schd-run-error">
                    ${tt('scheduleDetail.stoppedAtStep', { step: run.steps.indexOf(stopped) + 1 })}
                    ${' · '}${stopped.error || run.failure_message}
                  </p>
                `}
                ${!stopped && run.failure_message && status !== 'completed' && html`
                  <p class=${status === 'skipped' || status === 'cancelled' ? 'mcsh-schd-run-note' : 'mcsh-schd-run-error'}>
                    ${run.failure_message}
                  </p>
                `}
                ${run.steps.length > 0 && html`
                  <ol class="mcsh-schd-run-steps">
                    ${run.steps.map((step) => html`
                      <li class=${`mcsh-schd-run-step mcsh-schd-run-step--${step.status}`} key=${step.task_id}>
                        <${Icon} name=${stepMark(step.status)} size=${14} />
                        <span class="mcsh-schd-run-step-name">${actionLabel(step.action, tt)}</span>
                        ${taskPayloadText(step) && html`<code class="mcsh-schd-run-step-payload">${taskPayloadText(step)}</code>`}
                        <span class="mcsh-schd-run-step-status">
                          ${step.status === 'pending' ? tt('scheduleDetail.stepDidNotRun') : tt(`scheduleDetail.run_${runStatusKey(step.status)}`)}
                        </span>
                        ${step.status === 'skipped' && step.error && html`
                          <span class="mcsh-schd-run-step-note">${step.error}</span>
                        `}
                      </li>
                    `)}
                  </ol>
                `}
              </article>
            `;
          })}
        </div>
      `}
    </div>
  `;
}

/**
 * One schedule, managed inside the Schedules tab.
 *
 * It used to be its own route with its own shell (a page-wide hero, a lone
 * "Back to Server" link, its own centred column), so pressing Manage dropped
 * the sidebar, the power controls and the tab strip, and the panel appeared to
 * end. Now it is a place within the tab, like a directory in the file manager:
 * same header shape as the list, the dashboard's panel cards for the body.
 *
 * The schedule comes from the list the tab already loaded, so there is one
 * fetch, one reload path, and no chance of the two views disagreeing about
 * whether a run is in flight. Only the run history is its own request.
 */
function ScheduleManage({
  tt,
  uuid,
  server,
  scheduleId,
  schedule,
  loading,
  busy,
  onChanged,
  onRun,
  onToggle,
  onEdit,
  onDelete,
}) {
  const [modal, setModal] = useState(null);
  const [taskBusy, setTaskBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const back = `/servers/${uuid}?tab=schedules`;
  const marker = `${schedule?.last_run_at || ''}|${schedule?.is_processing ? 1 : 0}|${schedule?.revision || 0}`;

  // History follows the schedule, so a run that just finished appears
  // alongside the updated "last run" without a reload. A schedule seen before
  // draws its last runs at once.
  const history = useResource(
    `${uuid}:schedules:${scheduleId}:runs`,
    () => api.get(`portal/servers/${uuid}/schedules/${scheduleId}/runs?limit=${RUNS_SHOWN}`).then(asRunList),
  );
  const runs = history.data;
  const runsError = runs == null && Boolean(history.error);
  const reloadRuns = useRef(history.reload);
  reloadRuns.current = history.reload;
  const lastMarker = useRef(marker);
  useEffect(() => {
    if (lastMarker.current === marker) return;
    lastMarker.current = marker;
    reloadRuns.current();
  }, [marker]);

  useEffect(() => {
    if (!modal) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && !taskBusy) closeModal();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal, taskBusy]);

  function closeModal() {
    setModal(null);
    setFormError('');
    setTaskBusy(false);
  }

  async function withTask(work) {
    setTaskBusy(true);
    setFormError('');
    try {
      await work();
      closeModal();
      onChanged();
    } catch (err) {
      setFormError(formatApiError(err));
    } finally {
      setTaskBusy(false);
    }
  }

  const submitTask = (body) => withTask(() => (
    modal?.type === 'edit-task' && modal.task
      ? api.put(`portal/servers/${uuid}/schedules/${scheduleId}/tasks/${modal.task.id}`, body)
      : api.post(`portal/servers/${uuid}/schedules/${scheduleId}/tasks`, body)
  ));

  const submitDeleteTask = (task) => withTask(() => (
    api.delete(`portal/servers/${uuid}/schedules/${scheduleId}/tasks/${task.id}`)
  ));

  function moveTask(index, direction) {
    const list = schedule?.tasks || [];
    const target = index + direction;
    if (taskBusy || target < 0 || target >= list.length) return;
    const order = list.map((t) => t.id);
    [order[index], order[target]] = [order[target], order[index]];
    withTask(() => api.post(
      `portal/servers/${uuid}/schedules/${scheduleId}/tasks/reorder`,
      { task_ids: order },
    ));
  }

  const backLink = html`
    <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-sch-back" href=${back} onClick=${go(back)}>
      <${Icon} name="chevron-left" size=${16} />
      ${tt('scheduleDetail.backToSchedules')}
    </a>
  `;

  const tasks = schedule?.tasks || [];
  const canUpdate = Boolean(schedule) && canUpdateSchedule(server || {});
  const canDelete = Boolean(schedule) && canDeleteSchedule(server || {});
  const working = busy || taskBusy;

  return html`
    <div class="mcsh-sch">
      <div class="mcsh-sch-head">
        <div class="mcsh-sch-head-copy">
          ${backLink}
          <span class="mcsh-sch-mark"><${Icon} name="clock" size=${20} /></span>
          <div>
            <div class="mcsh-sch-name-row">
              <h1 class="mcsh-h4">${schedule?.name || tt('scheduleDetail.schedule')}</h1>
              ${schedule
                && html`
                  <span class=${`mcsh-sch-pill ${schedule.is_active ? PILL_TONE.ok : PILL_TONE.off}`}>
                    ${schedule.is_active ? tt('scheduleDetail.active') : tt('scheduleDetail.inactive')}
                  </span>
                `}
              ${schedule?.is_processing
                && html`
                  <span class=${`mcsh-sch-pill ${PILL_TONE.busy}`}>
                    ${tt('scheduleDetail.processing')}
                  </span>
                `}
              ${schedule?.last_run_failed
                && html`
                  <span class=${`mcsh-sch-pill ${PILL_TONE.bad}`}>
                    ${tt('schedules.lastRunFailed')}
                  </span>
                `}
            </div>
            <p class="mcsh-muted mcsh-sm">
              ${schedule ? html`${describeCron(schedule, tt)} · ${schedule.timezone || 'UTC'}` : '\u00a0'}
            </p>
          </div>
        </div>
        <div class="mcsh-sch-actions">
          ${canUpdate
            && html`
              <button
                type="button"
                class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
                disabled=${working || schedule.is_processing}
                onClick=${() => onRun(schedule)}
              >${tt('scheduleDetail.runNow')}</button>
              <button
                type="button"
                class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                disabled=${working}
                onClick=${() => onToggle(schedule)}
              >${schedule.is_active ? tt('schedules.pause') : tt('schedules.resume')}</button>
              <button
                type="button"
                class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-sch-edit"
                onClick=${() => onEdit(schedule)}
              >
                <${Icon} name="pencil" size=${16} />
              </button>
            `}
          ${canDelete
            && html`
              <button
                type="button"
                class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-sch-delete"
                onClick=${() => onDelete(schedule)}
              >
                <${Icon} name="trash" size=${16} />
              </button>
            `}
        </div>
      </div>

      ${schedule?.is_processing
        && html`<p class="mcsh-sch-running">${tt('scheduleDetail.editsApplyNextRun')}</p>`}
      ${schedule?.last_run_failed && schedule.last_failure_message
        && html`<p class="mcsh-sch-form-error">${schedule.last_failure_message}</p>`}
      ${formError && !modal && html`<p class="mcsh-sch-form-error">${formError}</p>`}

      ${loading && html`<div class="mcsh-skel mcsh-sch-skel mcsh-sch-skel--manage" aria-hidden="true"></div>`}
      ${!loading && !schedule
        && html`
          <div class="mcsh-sch-empty">
            <${Icon} name="clock" size=${64} class="mcsh-sch-empty-icon" />
            <h3>${tt('scheduleDetail.scheduleNotFound')}</h3>
          </div>
        `}

      ${schedule && html`
      <section class="mcsh-panel">
        <div class="mcsh-panel__head">
          <span class="mcsh-panel__title">
            <${Icon} name="clock" size=${16} />
            ${tt('scheduleDetail.schedule')}
          </span>
          ${canUpdate
            && html`
              <button
                type="button"
                class="mcsh-btn mcsh-btn-outline mcsh-btn--sm"
                onClick=${() => onEdit(schedule)}
              >${tt('scheduleDetail.editSchedule')}</button>
            `}
        </div>
        <div class="mcsh-panel__body">
          <div class="mcsh-sch-meta">
            <div class="mcsh-sch-field">
              <p class="mcsh-sch-label">${tt('scheduleDetail.cronExpression')}</p>
              <p class="mcsh-sch-value mcsh-sch-value--mono">${cronString(schedule)}</p>
            </div>
            <div class="mcsh-sch-field">
              <p class="mcsh-sch-label">${tt('scheduleDetail.timezone')}</p>
              <p class="mcsh-sch-value">${schedule.timezone || 'UTC'}</p>
            </div>
            ${schedule.next_run_at
              && html`
                <div class="mcsh-sch-field">
                  <p class="mcsh-sch-label">${tt('scheduleDetail.nextRun')}</p>
                  <p class="mcsh-sch-value">${dateTime(schedule.next_run_at)}</p>
                </div>
              `}
            ${schedule.last_run_at
              && html`
                <div class="mcsh-sch-field">
                  <p class="mcsh-sch-label">${tt('scheduleDetail.lastRun')}</p>
                  <p class="mcsh-sch-value mcsh-sch-value--quiet">${dateTime(schedule.last_run_at)}</p>
                </div>
              `}
            <div class="mcsh-sch-field">
              <p class="mcsh-sch-label">${tt('schedules.runWhen')}</p>
              <p class="mcsh-sch-value">
                ${schedule.only_when_online ? tt('schedules.onlyWhenOnline') : tt('schedules.always')}
              </p>
            </div>
          </div>
        </div>
      </section>

      <section class="mcsh-panel">
        <div class="mcsh-panel__head">
          <span class="mcsh-panel__title">
            <${Icon} name="layers" size=${16} />
            ${tt('scheduleDetail.tasks')}
          </span>
          ${canUpdate && html`
            <button
              type="button"
              class="mcsh-btn mcsh-btn-accent mcsh-btn--sm mcsh-schd-add"
              onClick=${() => {
                setFormError('');
                setModal({ type: 'add-task' });
              }}
            >
              <${Icon} name="plus" size=${16} />
              ${tt('scheduleDetail.addTask')}
            </button>
          `}
        </div>
        <div class="mcsh-panel__body">
          ${tasks.length === 0
            ? html`
                <div class="mcsh-sch-empty mcsh-sch-empty--slim">
                  <${Icon} name="clock" size=${48} class="mcsh-sch-empty-icon" />
                  <p>${tt('scheduleDetail.noTasksConfigured')}</p>
                </div>
              `
            : html`
                <div class="mcsh-schd-list">
                  ${tasks.map(
                    (task, index) => html`
                      <article class="mcsh-schd-task" key=${task.id}>
                        <span class="mcsh-schd-seq">${index + 1}</span>
                        <div class="mcsh-schd-task-body">
                          <div class="mcsh-schd-task-name">
                            <${Icon} name=${actionIcon(task.action)} size=${16} />
                            <span>${actionLabel(task.action, tt)}</span>
                          </div>
                          ${taskPayloadText(task)
                            && html`<p class="mcsh-schd-payload">${taskPayloadText(task)}</p>`}
                          <div class="mcsh-schd-task-meta">
                            ${task.time_offset > 0
                              && html`
                                <span>${tt('scheduleDetail.delay')}: ${task.time_offset}s</span>
                              `}
                            ${task.continue_on_failure
                              && html`<span>${tt('scheduleDetail.continueOnFailure')}</span>`}
                          </div>
                        </div>
                        ${canUpdate && html`
                          <div class="mcsh-schd-task-actions">
                            <button
                              type="button"
                              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-schd-move mcsh-schd-move--up"
                              title=${tt('scheduleDetail.moveUp')}
                              aria-label=${tt('scheduleDetail.moveUp')}
                              disabled=${taskBusy || index === 0}
                              onClick=${() => moveTask(index, -1)}
                            >
                              <${Icon} name="chevron-down" size=${16} />
                            </button>
                            <button
                              type="button"
                              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-schd-move"
                              title=${tt('scheduleDetail.moveDown')}
                              aria-label=${tt('scheduleDetail.moveDown')}
                              disabled=${taskBusy || index === tasks.length - 1}
                              onClick=${() => moveTask(index, 1)}
                            >
                              <${Icon} name="chevron-down" size=${16} />
                            </button>
                            <button
                              type="button"
                              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                              title=${tt('scheduleDetail.editTask')}
                              aria-label=${tt('scheduleDetail.editTask')}
                              onClick=${() => {
                                setFormError('');
                                setModal({ type: 'edit-task', task });
                              }}
                            >
                              <${Icon} name="pencil" size=${16} />
                            </button>
                            <button
                              type="button"
                              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-sch-delete"
                              title=${tt('scheduleDetail.deleteTask')}
                              aria-label=${tt('scheduleDetail.deleteTask')}
                              onClick=${() => {
                                setFormError('');
                                setModal({ type: 'delete-task', task });
                              }}
                            >
                              <${Icon} name="trash" size=${16} />
                            </button>
                          </div>
                        `}
                      </article>
                    `,
                  )}
                </div>
              `}
        </div>
      </section>

      <section class="mcsh-panel">
        <div class="mcsh-panel__head">
          <span class="mcsh-panel__title">
            <${Icon} name="activity" size=${16} />
            ${tt('scheduleDetail.recentRuns')}
          </span>
        </div>
        <div class="mcsh-panel__body">
          <${RecentRuns} tt=${tt} runs=${runs} failed=${runsError} />
        </div>
      </section>
      `}

      ${(modal?.type === 'add-task' || modal?.type === 'edit-task')
        && html`
          <${TaskFormModal}
            tt=${tt}
            task=${modal.type === 'edit-task' ? modal.task : null}
            server=${server}
            busy=${taskBusy}
            error=${formError}
            onClose=${closeModal}
            onSubmit=${submitTask}
          />
        `}
      ${modal?.type === 'delete-task'
        && html`
          <${DeleteTaskModal}
            tt=${tt}
            busy=${taskBusy}
            error=${formError}
            onClose=${closeModal}
            onConfirm=${() => submitDeleteTask(modal.task)}
          />
        `}
    </div>
  `;
}
