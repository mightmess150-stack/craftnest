/**
 * The period picker: one range to look at, and optionally one to compare it
 * with. Two buttons and a swap: the compared range, then ⇄, then the main
 * range. Each button opens a popover of choices (`lib/staff-period.js` holds
 * the presets and the date math); "Custom range" and "Custom dates" turn the
 * popover into a calendar of two months (one under 640px) with weeks from
 * Monday and no future days.
 *
 * It holds no state of its own: `value` is `{ range, from, to, compare,
 * cfrom, cto }` as `useUrlFilters` keeps it, and every choice is one
 * `onChange(patch)`. The popover is mounted on `<body>` and placed against
 * the viewport like a `Menu`; Escape closes it and returns focus to its
 * button.
 *
 * Pages import from `components/staff-ui.js`, which re-exports this module.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useLayoutEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import {
  COMPARE_MODES, PERIOD_MAX_DAYS, PERIOD_PRESETS, compareLabel, compareRange, daysBetween, dayText, isoDay, localDay, parseDay, presetLabel,
  rangeText, rememberPeriod, resolvePeriod,
} from '../lib/staff-period.js';
import { Portal } from './portal.js';
import { Button, IconButton, cx } from './staff-controls.js';
import { placePopover, popSize } from './staff-menu.js';
import { useNow } from './staff-ui.js';

const html = htm.bind(h);

const NARROW = '(max-width: 639px)';
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Whether the viewport is a phone's: the calendar shows one month there. */
function useNarrow() {
  const [narrow, setNarrow] = useState(() => typeof matchMedia === 'function' && matchMedia(NARROW).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return undefined;
    const mq = matchMedia(NARROW);
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return narrow;
}

const FOCUSABLE = 'button:not([disabled]), [tabindex="0"]';

/** The custom properties a placed popover carries; nothing until it is measured. */
function popVars(pos) {
  if (!pos) return undefined;
  return `--staff-pop-top:${pos.top}px;--staff-pop-left:${pos.left}px${pos.maxHeight ? `;--staff-pop-max:${pos.maxHeight}px` : ''}`;
}

/**
 * The popover both buttons open: placed under (or over) its anchor, closed by
 * Escape (focus returns to the button), a press outside, a scroll elsewhere
 * or a resize, and holding Tab inside itself the way a dialog does.
 * `layout` changes when the content changes size (a list becoming a
 * calendar), so the popover is placed again.
 */
function PickerPop({ anchor, label, layout, onClose, children }) {
  const popRef = useRef(null);
  const [pos, setPos] = useState(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const pop = popRef.current;
    const el = anchor.current;
    if (!pop || !el) return;
    const next = placePopover(el.getBoundingClientRect(), popSize(pop), 'left');
    setPos((prev) => (prev && prev.top === next.top && prev.left === next.left && prev.maxHeight === next.maxHeight ? prev : next));
  }, [layout]);

  useEffect(() => {
    const onDoc = (e) => {
      if (popRef.current?.contains(e.target) || anchor.current?.contains(e.target)) return;
      closeRef.current(false);
    };
    const onMove = (e) => {
      if (e.type === 'scroll' && e.target !== document && e.target instanceof Node && popRef.current?.contains(e.target)) return;
      closeRef.current(false);
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('touchstart', onDoc, { passive: true });
    window.addEventListener('resize', onMove);
    document.addEventListener('scroll', onMove, true);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('touchstart', onDoc);
      window.removeEventListener('resize', onMove);
      document.removeEventListener('scroll', onMove, true);
    };
  }, []);

  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeRef.current(true);
      return;
    }
    if (e.key !== 'Tab') return;
    const list = Array.from(popRef.current?.querySelectorAll(FOCUSABLE) || []).filter((el) => el.getClientRects().length > 0);
    if (!list.length) return;
    const at = list.indexOf(document.activeElement);
    if (e.shiftKey && at <= 0) { e.preventDefault(); list[list.length - 1].focus(); }
    else if (!e.shiftKey && (at === -1 || at === list.length - 1)) { e.preventDefault(); list[0].focus(); }
  };

  return html`
    <${Portal}>
      <div ref=${popRef} class=${cx('mcsh-staff-pop', 'mcsh-staff-period__pop', !pos && 'is-measuring')} role="dialog" aria-label=${label} data-staff-popover
        style=${popVars(pos)} onKeyDown=${onKey}>
        ${children}
      </div>
    <//>
  `;
}

/**
 * One choice from a list, a radio group of buttons. The chosen one is the
 * Tab stop; the arrows, Home and End move between them. `options` =
 * [{ key, label, hint, after, icon }].
 */
function ChoiceList({ options, current, onPick, label }) {
  const ref = useRef(null);
  useEffect(() => {
    // The popover is hidden until it is placed, and a hidden control refuses focus.
    const t = setTimeout(() => (ref.current?.querySelector('[aria-checked="true"]') || ref.current?.querySelector('button'))?.focus({ preventScroll: true }), 0);
    return () => clearTimeout(t);
  }, []);
  const onKey = (e) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step && e.key !== 'Home' && e.key !== 'End') return;
    const items = Array.from(ref.current?.querySelectorAll('button:not([disabled])') || []);
    if (!items.length) return;
    const at = items.indexOf(document.activeElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (at + step + items.length) % items.length;
    e.preventDefault();
    items[next].focus();
  };
  const anyChosen = options.some((o) => o.key === current);
  return html`
    <div ref=${ref} class="mcsh-staff-period__list" role="radiogroup" aria-label=${label} onKeyDown=${onKey}>
      ${options.map((o, i) => html`
        <div key=${o.key} class="mcsh-staff-period__item">
          <${Button} variant="quiet" size="sm" role="radio" aria-checked=${o.key === current ? 'true' : 'false'}
            tabindex=${o.key === current || (!anyChosen && i === 0) ? 0 : -1} class=${cx('mcsh-staff-period__opt', o.key === current && 'is-on')}
            onClick=${() => onPick(o.key)}>
            <span class="mcsh-staff-period__optlabel">${o.label}</span>
            ${o.hint && html`<span class="mcsh-staff-period__opthint">${o.hint}</span>`}
            ${o.key === current && html`<${Icon} name="check" size=${14} />`}
          <//>
          ${o.after && html`<div class="mcsh-staff-period__sep" role="separator"></div>`}
        </div>
      `)}
    </div>
  `;
}

// --- the calendar --------------------------------------------------------------------

const monthStart = (day) => { const d = parseDay(day); return { y: d.getUTCFullYear(), m: d.getUTCMonth() }; };
const monthShift = ({ y, m }, n) => { const t = y * 12 + m + n; return { y: Math.floor(t / 12), m: t - Math.floor(t / 12) * 12 }; };
const monthIndex = ({ y, m }) => y * 12 + m;
const dayOf = (y, m, d) => isoDay(new Date(Date.UTC(y, m, d)));
const monthName = ({ y, m }) => new Date(Date.UTC(y, m, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** The weeks of a month, Monday first: arrays of seven day strings, with null before the 1st and after the last. */
export function monthWeeks({ y, m }) {
  const lead = (new Date(Date.UTC(y, m, 1)).getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const cells = [...Array(lead).fill(null), ...Array.from({ length: count }, (_, i) => dayOf(y, m, i + 1))];
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, w) => cells.slice(w * 7, w * 7 + 7));
}

/**
 * Two months (one on a phone) to pick a range from. The first press starts
 * it, the second ends it (an earlier second press turns the range round), and
 * Apply hands both days back. `today` is the last day that can be picked;
 * a range longer than `maxDays` cannot be applied.
 */
function RangeCalendar({ from, to, today, maxDays = PERIOD_MAX_DAYS, title, onApply, onCancel }) {
  const narrow = useNarrow();
  const [start, setStart] = useState(from || null);
  const [end, setEnd] = useState(to || null);
  const [pending, setPending] = useState(false);
  const [hover, setHover] = useState(null);
  const current = monthStart(today);
  const [view, setView] = useState(() => {
    const first = start ? monthStart(start) : monthShift(current, -1);
    return !narrow && monthIndex(monthShift(first, 1)) > monthIndex(current) ? monthShift(current, -1) : first;
  });
  const [focus, setFocus] = useState(end || start || today);
  const grid = useRef(null);

  const months = narrow ? [view] : [view, monthShift(view, 1)];
  // The right-hand month never passes this one: pull the view back so the latest month shows on the right.
  const last = months[months.length - 1];
  useEffect(() => {
    if (monthIndex(last) > monthIndex(current)) setView((v) => monthShift(v, monthIndex(current) - monthIndex(last)));
  }, [narrow, view.y, view.m]);

  // Focus follows the day the keys moved to. It waits a tick on the first run:
  // the popover is hidden until it has been measured, and a hidden control refuses focus.
  const first = useRef(true);
  useEffect(() => {
    const move = () => (grid.current?.querySelector(`[data-day="${focus}"]`) || grid.current?.querySelector('button:not([disabled])'))?.focus({ preventScroll: true });
    if (!first.current) { move(); return undefined; }
    first.current = false;
    const t = setTimeout(move, 0);
    return () => clearTimeout(t);
  }, [focus]);

  const pick = (day) => {
    setFocus(day);
    if (!pending) { setStart(day); setEnd(day); setPending(true); return; }
    const a = start <= day ? start : day;
    const b = start <= day ? day : start;
    setStart(a); setEnd(b); setPending(false); setHover(null);
  };

  const shown = pending && hover ? (start <= hover ? [start, hover] : [hover, start]) : [start, end];
  const days = shown[0] && shown[1] ? daysBetween(shown[0], shown[1]) : null;
  const tooLong = days != null && days > maxDays;
  const ready = Boolean(start && end) && !pending && !tooLong;

  const go = (day) => {
    const clamped = day > today ? today : day;
    setFocus(clamped);
    const m = monthStart(clamped);
    const lo = monthIndex(view);
    const hi = monthIndex(months[months.length - 1]);
    if (monthIndex(m) < lo) setView(m);
    else if (monthIndex(m) > hi) setView(monthShift(m, narrow ? 0 : -1));
  };
  const onKey = (e, day) => {
    const d = parseDay(day);
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    let next = null;
    if (by) next = isoDay(new Date(d.getTime() + by * 86400000));
    else if (e.key === 'PageUp' || e.key === 'PageDown') {
      const t = monthShift(monthStart(day), e.key === 'PageUp' ? -1 : 1);
      next = dayOf(t.y, t.m, Math.min(d.getUTCDate(), new Date(Date.UTC(t.y, t.m + 1, 0)).getUTCDate()));
    } else if (e.key === 'Home') next = isoDay(new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86400000));
    else if (e.key === 'End') next = isoDay(new Date(d.getTime() + (6 - ((d.getUTCDay() + 6) % 7)) * 86400000));
    if (!next) return;
    e.preventDefault();
    go(next);
  };

  return html`
    <div class="mcsh-staff-cal">
      <div class="mcsh-staff-cal__title">${title}</div>
      <div class="mcsh-staff-cal__nav">
        <${IconButton} icon="chevron-left" label="Previous month" onClick=${() => setView((v) => monthShift(v, -1))} />
        <span class="mcsh-staff-cal__nav-gap"></span>
        <${IconButton} icon="chevron-right" label="Next month" disabled=${monthIndex(last) >= monthIndex(current)} onClick=${() => setView((v) => monthShift(v, 1))} />
      </div>
      <div ref=${grid} class="mcsh-staff-cal__months">
        ${months.map((mo) => html`
          <div key=${`${mo.y}-${mo.m}`} class="mcsh-staff-cal__month" role="group" aria-label=${monthName(mo)}>
            <div class="mcsh-staff-cal__name">${monthName(mo)}</div>
            <div class="mcsh-staff-cal__week" aria-hidden="true">${WEEK.map((w) => html`<span key=${w}>${w}</span>`)}</div>
            ${monthWeeks(mo).map((week, wi) => html`
              <div key=${wi} class="mcsh-staff-cal__row">
                ${week.map((day, di) => {
                  if (!day) return html`<span key=${di} class="mcsh-staff-cal__blank"></span>`;
                  const future = day > today;
                  const a = shown[0];
                  const b = shown[1];
                  const edge = day === a || day === b;
                  const inside = a && b && day > a && day < b;
                  return html`
                    <${Button} key=${di} variant="quiet" size="sm" data-day=${day} disabled=${future} aria-pressed=${edge ? 'true' : 'false'}
                      aria-label=${dayText(day)} tabindex=${day === focus ? 0 : -1}
                      class=${cx('mcsh-staff-cal__day', day === a && 'is-start', day === b && 'is-end', inside && 'is-in', day === today && 'is-today')}
                      onClick=${() => pick(day)} onMouseEnter=${() => { if (pending) setHover(day); }} onKeyDown=${(e) => onKey(e, day)}>${Number(day.slice(8))}<//>
                  `;
                })}
              </div>
            `)}
          </div>
        `)}
      </div>
      <div class="mcsh-staff-cal__foot">
        <span class=${cx('mcsh-staff-cal__sum', tooLong && 'is-bad')} aria-live="polite">
          ${tooLong ? `At most ${PERIOD_MAX_DAYS} days` : pending ? 'Pick the last day' : days ? `${rangeText(shown[0], shown[1])} · ${days} day${days === 1 ? '' : 's'}` : 'Pick the first day'}
        </span>
        <span class="mcsh-staff-cal__actions">
          <${Button} size="sm" variant="ghost" onClick=${onCancel}>Cancel<//>
          <${Button} size="sm" variant="accent" disabled=${!ready} onClick=${() => onApply(start, end)}>Apply<//>
        </span>
      </div>
    </div>
  `;
}

// --- the picker ------------------------------------------------------------------------------

const MAIN_OPTIONS = PERIOD_PRESETS.map((p) => ({ key: p.key, label: p.label, after: p.after }));

/**
 * `value` = { range, from, to, compare, cfrom, cto }; `onChange(patch)` takes
 * only what changed (a preset also clears `from` and `to`, and All time also
 * clears the comparison). `allowCompare={false}` leaves the compared range
 * and the swap out. `ariaLabel` names the group.
 */
export function PeriodPicker({ value, onChange, allowCompare = true, ariaLabel = 'Period', class: cls = '' }) {
  const now = useNow(60000);
  const today = localDay(new Date(now));
  const r = resolvePeriod(value, new Date(now));
  const [open, setOpen] = useState(null);
  const [calendar, setCalendar] = useState(false);
  const mainBox = useRef(null);
  const cmpBox = useRef(null);

  const close = (restore) => {
    const box = open === 'compare' ? cmpBox : mainBox;
    setOpen(null);
    setCalendar(false);
    if (restore) box.current?.querySelector('button')?.focus({ preventScroll: true });
  };
  const show = (which) => {
    if (open === which) { close(true); return; }
    setCalendar(false);
    setOpen(which);
  };

  const pickRange = (key) => {
    if (key === 'custom') { setCalendar(true); return; }
    rememberPeriod(key);
    onChange?.({ range: key, from: '', to: '', ...(key === 'all_time' ? { compare: 'none', cfrom: '', cto: '' } : {}) });
    close(true);
  };
  const pickCompare = (key) => {
    if (key === 'custom') { setCalendar(true); return; }
    onChange?.({ compare: key, cfrom: '', cto: '' });
    close(true);
  };

  const mainWord = r.range === 'custom' ? rangeText(r.from, r.to) : presetLabel(r.range);
  const mainDates = r.range === 'custom' ? '' : (r.all ? '' : rangeText(r.from, r.to));
  const hasCompare = allowCompare && r.compare;
  const cmpWord = r.compare ? (r.compareMode === 'custom' ? rangeText(r.compare.from, r.compare.to) : compareLabel(r.compareMode)) : 'No comparison';
  const cmpDates = r.compare && r.compareMode !== 'custom' ? rangeText(r.compare.from, r.compare.to) : '';

  const swap = () => {
    if (!r.compare) return;
    onChange?.({ range: 'custom', from: r.compare.from, to: r.compare.to, compare: 'custom', cfrom: r.from, cto: r.to });
  };

  const compareOptions = COMPARE_MODES.map((m) => {
    const range = r.from && m.key !== 'none' && m.key !== 'custom' ? compareRange(r.from, r.to, m.key) : null;
    return { key: m.key, label: m.label, hint: range ? rangeText(range.from, range.to) : '' };
  });

  return html`
    <div class=${cx('mcsh-staff-period', cls)} role="group" aria-label=${ariaLabel}>
      ${allowCompare && html`
        <span ref=${cmpBox} class="mcsh-staff-period__box">
          <${Button} variant="ghost" size="sm" iconRight="chevron-down" class=${cx('mcsh-staff-period__btn', 'is-compare', !r.compare && 'is-none')} aria-haspopup="dialog"
            aria-expanded=${open === 'compare' ? 'true' : 'false'} disabled=${r.all} title=${r.all ? 'All time has nothing to compare with' : 'Choose what to compare with'}
            onClick=${() => show('compare')}>
            <span class="mcsh-staff-period__word">${cmpWord}</span>
            ${cmpDates && html`<span class="mcsh-staff-period__dates">${cmpDates}</span>`}
          <//>
        </span>
        ${hasCompare && html`<${IconButton} icon="arrow-right-left" label="Swap the two ranges" onClick=${swap} class="mcsh-staff-period__swap" />`}
      `}
      <span ref=${mainBox} class="mcsh-staff-period__box">
        <${Button} variant="ghost" size="sm" class="mcsh-staff-period__btn" icon="calendar" iconRight="chevron-down" aria-haspopup="dialog" aria-expanded=${open === 'main' ? 'true' : 'false'}
          title="Choose the range" onClick=${() => show('main')}>
          <span class="mcsh-staff-period__word">${mainWord}</span>
          ${mainDates && html`<span class="mcsh-staff-period__dates">${mainDates}</span>`}
        <//>
      </span>
      ${open === 'main' && html`
        <${PickerPop} anchor=${mainBox} label="Choose the range" layout=${calendar ? 'calendar' : 'list'} onClose=${close}>
          ${calendar
            ? html`<${RangeCalendar} title="Custom range" from=${r.from || ''} to=${r.to || ''} today=${today}
                onCancel=${() => setCalendar(false)}
                onApply=${(from, to) => { onChange?.({ range: 'custom', from, to }); close(true); }} />`
            : html`<${ChoiceList} label="Range" options=${MAIN_OPTIONS} current=${r.range} onPick=${pickRange} />`}
        <//>
      `}
      ${open === 'compare' && html`
        <${PickerPop} anchor=${cmpBox} label="Choose what to compare with" layout=${calendar ? 'calendar' : 'list'} onClose=${close}>
          ${calendar
            ? html`<${RangeCalendar} title="Custom dates" from=${r.compare?.from || ''} to=${r.compare?.to || ''} today=${today}
                onCancel=${() => setCalendar(false)}
                onApply=${(from, to) => { onChange?.({ compare: 'custom', cfrom: from, cto: to }); close(true); }} />`
            : html`<${ChoiceList} label="Compare with" options=${compareOptions} current=${r.compareMode} onPick=${pickCompare} />`}
        <//>
      `}
    </div>
  `;
}

export { html };
