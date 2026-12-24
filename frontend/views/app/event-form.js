// @ts-nocheck: the views are untyped, and tsc reaches them through boot.js.
/* The form that logs an event on a task. It takes the place of the comment
   box under the task's activity, and leaves that box as it is. */

import { UIMotion } from '../../src/app/motion.js';
import { patchInPlace } from '../../src/app/rows.js';
import { elementFrom } from '../../src/app/trusted-types.js';
import { oneLine } from '../../src/data/wire.js';
import { STAGES, activityIcon, openEntry } from '../../src/features/activity/activity.js';
import { minuteOf } from '../../src/features/activity/clock.js';
import { dateHtml, dateValue, selectHtml, setFieldError } from './controls.js';
import { I, UIAction, clockTime, d, esc, humanShort, instanceDateKey, instantAt, setHTML } from './format.js';
import { App, canBoard, collaborationController, instanceNow, me, recovery, runtime, state, taskById } from './model.js';
import { announce } from './toasts.js';

/**
 * The event being written, for one person and task. `day` and `time` are null
 * while it happens now. `panel` is what stands open over the form: the
 * `names`, those with `query` in them and the group of `stage` first, or
 * `when`. A closed form keeps its text until the person leaves the page.
 */
let draft = null;
/**
 * Events that wait for their writer on their task's page: they signed out as
 * they wrote one, or left while it was on its way and it couldn't be logged.
 */
let kept = [];
let interactions = 0;
const isFor = (event, task) => !!event && event.taskId === task?.internalId && event.userId === me()?.id;

/** The ready names by group, once the form's first opening has read them. */
let readyNames = null, reading = null, readFailed = false;
function readNames() {
  if (readyNames || reading) return;
  readFailed = false;
  reading = runtime().transport.api.eventNames().then((groups) => { readyNames = groups; }, () => { readFailed = true; }).finally(() => { reading = null; redraw(); });
}
const readyName = (name) => readyNames?.flatMap(({ names }) => names).find((ready) => ready.name.toLowerCase() === oneLine(name).toLowerCase());
/** While the list is open, a text that isn't a ready name may still become one. */
const isUnfinished = () => draft.panel === 'names' && !readyName(draft.name);

// ---------- the time ----------

/** `18:30` from such as `18:30`, `8:05` or `1830`, or null. */
function parseTime(text) {
  const [, hours, minutes] = /^(\d{1,2}):?(\d{2})$/.exec(text.trim()) ?? [];
  return hours < 24 && minutes < 60 ? `${hours.padStart(2, '0')}:${minutes}` : null;
}
const TOO_LATE = 'Time can’t be in the future.', TOO_EARLY = 'Time can’t be before the task was created.';
/** What is wrong with the time that the person set, if anything. */
function timeError(task) {
  if (draft.time === null) return '';
  const time = parseTime(draft.time);
  if (!time) return 'Enter a time such as 14:30.';
  const minute = minuteOf(instantAt(draft.day, time));
  return minute > minuteOf(instanceNow()) ? TOO_LATE : minute < minuteOf(task.created) ? TOO_EARLY : '';
}
function timeText() {
  if (draft.time === null) return 'Now';
  const time = parseTime(draft.time) ?? draft.time;
  return draft.day === instanceDateKey() ? time : `${humanShort(d(draft.day))}, ${time}`;
}
/** Once a task is done, only its card starts the clock again. An earlier event still counts. */
const movesClock = (task) => !task.completedAt || draft.time !== null && !timeError(task) && minuteOf(instantAt(draft.day, parseTime(draft.time))) <= minuteOf(task.completedAt);

// ---------- markup ----------

const markHtml = ({ starts, failed } = {}) => `<span class="event-mark${starts === 'waiting' ? ' is-waiting' : failed ? ' is-failed' : ''}" aria-hidden="true">${starts ? activityIcon(starts) : '<i></i>'}</span>`;
/** What a name of one's own can start. */
const STARTS = [['', 'Nothing', 'nothing'], ...Object.entries(STAGES), ['waiting', 'Waiting', 'waiting']]
  .map(([v, l, word = l]) => ({ v, l, shown: `Starts ${word}`, icon: markHtml({ starts: v }) }));

/** The names that the list offers, by group: the current stage's first, and last the text itself, as a name of one's own. */
function offered() {
  const isFirst = ({ title }) => title.toLowerCase() === draft.stage;
  const text = oneLine(draft.query), query = text.toLowerCase(), groups = readyNames ?? [];
  const found = [...groups.filter(isFirst), ...groups.filter((group) => !isFirst(group))]
    .map(({ title, names }) => ({ title, names: names.filter(({ name }) => name.toLowerCase().includes(query)) })).filter(({ names }) => names.length);
  return text && !readyName(text) ? [...found, { names: [{ name: text, own: true }] }] : found;
}

function namesHtml(task) {
  let index = 0;
  const starts = movesClock(task), option = (ready) => {
    const on = index === draft.active;
    return `<button type="button" role="option" tabindex="-1" id="event-option-${index++}" class="pop-opt event-option${on ? ' focus' : ''}" aria-selected="${on}" ${UIAction('pickEventName', ready.name)}>${
      ready.own ? `<span class="event-mark" aria-hidden="true">${I.plus}</span><span>Use “${esc(ready.name)}”</span>` : `${markHtml(ready)}<span>${esc(ready.name)}</span><small>${esc(starts && ready.effect || '')}</small>`}</button>`;
  };
  const state = readyNames ? '' : readFailed ? `<div class="event-names-state" role="alert">Could not load events. <button type="button" class="btn quiet" ${UIAction('retryEventNames')}>Retry</button></div>` : '<div class="event-names-state" role="status">Loading events…</div>';
  const groups = offered().map(({ title, names }) => title
    ? `<div role="group" aria-label="${esc(title)}"><div class="event-group" aria-hidden="true">${esc(title)}</div>${names.map(option).join('')}</div>` : `<div class="pop-sep"></div>${option(names[0])}`);
  return `${state}<div id="event-names" role="listbox" aria-label="Events">${groups.join('')}</div>`;
}

/** The date and time fields, which start at now. */
function whenHtml(task) {
  const day = { name: 'day', value: draft.day ?? instanceDateKey(), min: () => instanceDateKey(task.created), max: () => instanceDateKey(), minError: TOO_EARLY, maxError: TOO_LATE, pick: (value) => { setTime({ day: value }); App.checkEventTime(); } };
  return `<div class="field-row"><div class="field"><label for="event-day-input">Date</label>${dateHtml('event-day', day)}</div>
    <div class="field"><label for="event-time">Time</label><input class="ctl" id="event-time" name="time" value="${esc(draft.time ?? clockTime(instanceNow()))}" placeholder="HH:MM" maxlength="5" inputmode="numeric" autocomplete="off" spellcheck="false" ${UIAction.on('input', 'eventTimeInput', UIAction.value)} ${UIAction.on('blur', 'checkEventTime')}></div></div>
    <button type="button" class="event-now" ${UIAction('setEventToNow')}>Now</button>`;
}

/** Whether the form has the place of `task`'s comment box. */
export const eventFormIsOpen = (task) => isFor(draft, task) && draft.open && canBoard();

/** The form, while it has the place of `task`'s comment box. */
export function eventFormHtml(task) {
  if (!eventFormIsOpen(task)) return '';
  const { name, note, panel, sending } = draft, choosing = panel === 'names', held = sending ? ' readonly' : '';
  const chosen = !choosing && oneLine(name) ? readyName(name) ?? { starts: draft.starts, own: true } : null;
  const effect = !chosen || !movesClock(task) ? '' : chosen.own
    ? selectHtml('event-starts', { label: 'Effect', value: draft.starts, options: STARTS, disabled: sending, pick: (value) => { draft.starts = value; redraw(); } }) : esc(chosen.effect ?? '');
  return `<form class="cmt-new collaboration-composer event-form" novalidate aria-label="Log event" ${UIAction.on('submit', 'logEvent', UIAction.event)} ${UIAction.on('keydown', 'eventKey', UIAction.event)}>
    <div class="event-box"><div class="event-line">${chosen ? markHtml(chosen) : `<span class="event-mark" aria-hidden="true">${activityIcon('event')}</span>`}<input id="event-name" name="event" value="${esc(name)}" placeholder="Choose or type an event" aria-label="Event" maxlength="60" autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-controls="event-names" aria-expanded="${choosing}"${choosing && offered().length ? ` aria-activedescendant="event-option-${draft.active}"` : ''}${held} ${UIAction('openEventNames')} ${UIAction.on('input', 'eventNameInput', UIAction.value)}><button type="button" class="event-chip${timeError(task) ? ' is-wrong' : ''}" aria-controls="event-when" aria-expanded="${panel === 'when'}"${sending ? ' disabled' : ''} ${UIAction('toggleEventTime')}>${I.clock}<span class="sr-only">Time: </span><span>${esc(timeText())}</span>${I.chev}</button></div>
      <div class="event-line"><input id="event-note" name="note" value="${esc(note)}" placeholder="Add a note" aria-label="Note" maxlength="500" autocomplete="off"${held} ${UIAction.on('input', 'eventNoteInput', UIAction.value)}><span class="event-effect">${effect}</span></div></div>
    <div class="comment-composer-actions"><button type="button" class="btn quiet event-switch" ${UIAction('cancelEvent', UIAction.event)}>Cancel</button><button type="submit" class="btn primary"${!oneLine(name) ? ' disabled' : sending || isUnfinished() ? ' aria-disabled="true"' : ''}>Log event</button></div>
    <div class="pop event-names"${choosing ? '' : ' hidden'}>${choosing ? namesHtml(task) : ''}</div>
    <div class="pop event-when" id="event-when" role="group" aria-label="Time of the event"${panel === 'when' ? '' : ' hidden'} ${UIAction.on('input', 'eventWhenInput')}>${draft.time === null && panel !== 'when' ? '' : whenHtml(task)}</div>
  </form>`;
}

// ---------- the page ----------

const formOnPage = () => document.querySelector('.event-form');

/** Give the place under the activity to the form, or back to the comment box. */
function place() {
  const box = document.querySelector('.comment-box'), task = taskById(draft?.taskId);
  if (!box) return;
  formOnPage()?.remove(); box.hidden = eventFormIsOpen(task);
  if (box.hidden) box.after(elementFrom(eventFormHtml(task)));
}

/** Show the form as it is now, in place. The date and time stay as they are typed. */
function redraw() {
  const form = formOnPage(), task = taskById(draft?.taskId);
  if (!form || !eventFormIsOpen(task)) return;
  const next = elementFrom(eventFormHtml(task));
  for (const part of ['.event-box', '.comment-composer-actions', '.event-names']) patchInPlace(form.querySelector(part), next.querySelector(part));
  form.querySelector('.event-when').hidden = draft.panel !== 'when';
  fitPanel(); form.querySelector('.event-option.focus')?.scrollIntoView?.({ block: 'nearest' });
}

/** Keep what stands over the form within what shows of the page, of which a phone's keyboard takes its part. */
function fitPanel() {
  const form = draft?.panel && formOnPage(), page = form?.closest?.('.task-page');
  if (!page) return;
  const top = Math.max(page.getBoundingClientRect().top, window.visualViewport?.offsetTop ?? 0);
  form.style.setProperty('--room', `${Math.floor(form.getBoundingClientRect().top - top)}px`);
}

/** Offer the names with `query` in them. The stage that comes first stays first while the list is open, so no name moves away under a key. */
function offer(query) {
  const current = taskById(draft.taskId)?.activity?.at(-1)?.place;
  if (draft.panel !== 'names') draft.stage = { queue: 'plan', done: 'ship' }[current] ?? current;
  Object.assign(draft, { panel: 'names', query, active: 0 });
}
/** Open the list at the name that the field has. */
function openNames() {
  const chosen = readyName(draft.name); offer(chosen ? '' : draft.name);
  draft.active = Math.max(0, offered().flatMap(({ names }) => names).findIndex((name) => name === chosen || name.own)); redraw();
}
function closePanel() { draft.panel = null; redraw(); }

/** Set the day, the time or both. The one that isn't set yet is what its field shows. */
function setTime(change) {
  Object.assign(draft, { day: draft.day ?? (dateValue('event-day') || instanceDateKey()), time: draft.time ?? document.getElementById('event-time').value }, change); redraw();
}

const focus = (selector) => document.querySelector(selector)?.focus({ preventScroll: true });
/** Go on writing: the note, once the event has its name. */
function write() { if (draft.name) focus('#event-note'); else { openNames(); focus('#event-name'); } }

/** Open the form of `task` with `typed`, or with what the person typed there before. */
function open(task, typed) {
  if (typed || !isFor(draft, task)) draft = {
    userId: me()?.id, taskId: task.internalId, interactionId: ++interactions, name: '', note: '', starts: '', day: null, time: null, query: '', active: 0, ...typed, sending: false,
  };
  Object.assign(draft, { open: true, panel: null }); place(); readNames(); write();
  UIMotion.scrollInTask(formOnPage());
}

/** Give the comment box its place back, as for a reply. The form keeps its text. */
export function closeEventForm() { if (draft?.open) { draft.open = false; place(); } }
/** Drop the event with the page it was written on. One on its way waits, in case it can't be logged. */
export function forgetEvent() { if (draft?.sending) kept.push(draft); draft = null; }

/** What the person typed in the form and hasn't logged. `sending` says that it is on its way. */
export function eventDraft() {
  if (!draft || draft.userId !== me()?.id || !canBoard() || !oneLine(draft.name + draft.note)) return null;
  const { userId, taskId, interactionId, name, note, starts, day, time, sending } = draft;
  return { userId, taskId, interactionId, name, note, starts, day, time, sending };
}
/** Keep `event`, if there is one, for its writer's next sign-in. One on its way waits already. */
export function restoreEventDraft(event) { if (event && !event.sending) kept.push(event); }
/**
 * Open the form of `task`, whose page shows, with the event that waits for it,
 * but not while the person types. Returns whether it did.
 */
export function resumeEvent(task) {
  if (me()) kept = kept.filter(({ userId }) => userId === me().id);
  const event = kept.find((item) => isFor(item, task) && !item.sending);
  if (!event || !canBoard() || eventDraft() || document.activeElement?.matches('input,textarea')) return false;
  kept = kept.filter((item) => item !== event); open(task, event); return true;
}
// Leaving oneloop would lose the events that wait.
recovery.trackUnsaved(() => kept.length > 0, () => { draft = null; kept = []; });

Object.assign(App, {
  // Log event and Cancel stand in the same place, so the second press of a double-click lands on the other one.
  openEventForm(ev, taskId) { const task = taskById(taskId); if (task && canBoard() && !(ev?.detail > 1) && !resumeEvent(task)) open(task); },
  cancelEvent(ev) {
    if (ev?.detail > 1) { write(); return; }
    const here = formOnPage()?.contains(document.activeElement);
    draft = null; place(); if (here) focus('.comment-box .event-switch');
  },
  async logEvent(ev) {
    ev.preventDefault();
    const event = draft, task = taskById(event?.taskId), name = oneLine(event?.name ?? '');
    if (!task || !name || event.sending) return;
    // A press picks what the list offers for it, as Enter does.
    if (isUnfinished()) { document.querySelector('.event-option.focus')?.click(); return; }
    if (!recovery.ensureOnline()) return;
    if (!App.validateFormDates(ev.currentTarget) || event.time !== null && !App.checkEventTime()) {
      event.panel = 'when'; redraw(); focus('.event-when [aria-invalid]'); return;
    }
    // Safari leaves the focus to the page when a button is pressed. With focus in it, the form keeps its place on screen as the activity above it changes.
    if (document.activeElement === document.body) focus('.event-form [type=submit]');
    Object.assign(event, { sending: true, panel: null }); redraw();
    const saved = await collaborationController.logEvent({
      task, interactionId: event.interactionId, event: name, note: event.note.trim(), starts: readyName(name) || !movesClock(task) ? '' : event.starts,
      at: event.time === null ? null : instantAt(event.day, parseTime(event.time)) / 1000,
    });
    event.sending = false;
    if (saved) kept = kept.filter((item) => item !== event);
    // The person left the page meanwhile, and maybe writes another event by now.
    if (draft !== event) { if (saved) App.toast('Event logged'); else resumeEvent(state.view === 'task' ? taskById(state.taskId) : null); return; }
    if (!saved) { redraw(); return; }
    App.cancelEvent();
    const row = openEntry((entry) => entry.id === saved.id);
    if (row) { announce('Event logged'); UIMotion.flash(row); UIMotion.scrollInTask(row); } else App.toast('Event logged');
  },
  openEventNames() { if (draft && !draft.sending && draft.panel !== 'names') openNames(); },
  retryEventNames() { readNames(); redraw(); focus('#event-name'); },
  eventNameInput(name) {
    if (!draft) return;
    // What one name of one's own started doesn't go on to the next.
    if (!oneLine(name) || readyName(name)) draft.starts = '';
    draft.name = name; offer(name); redraw();
  },
  pickEventName(name) {
    if (!draft) return;
    if (readyName(name)) draft.starts = '';
    draft.name = name; closePanel(); document.getElementById('event-name').value = name; focus('#event-note');
  },
  eventNoteInput(note) { if (draft) draft.note = note; },
  toggleEventTime() {
    if (!draft) return;
    if (draft.panel === 'when') { closePanel(); return; }
    // While the event happens now, the fields show what now is.
    if (draft.time === null) setHTML(document.getElementById('event-when'), whenHtml(taskById(draft.taskId)));
    draft.panel = 'when'; redraw(); focus('#event-time'); document.getElementById('event-time').select();
  },
  eventTimeInput(time) { if (draft) setTime({ time }); },
  /** What was wrong with the time may not be, now that it or its date changes. */
  eventWhenInput() { const field = document.getElementById('event-time'); setFieldError(field, field.closest('.field'), ''); },
  /** Show what is wrong with the time under its field, or write the time out. Returns whether it is right. */
  checkEventTime() {
    const field = document.getElementById('event-time'), task = taskById(draft?.taskId);
    if (!field || !task || App.isRendering()) return false;
    const error = timeError(task); setFieldError(field, field.closest('.field'), error);
    if (draft.time !== null && !error) { draft.time = field.value = parseTime(draft.time); redraw(); }
    return !error;
  },
  setEventToNow() {
    Object.assign(draft, { day: null, time: null });
    // A wrong date goes with its field.
    setHTML(document.getElementById('event-when'), ''); closePanel(); focus('.event-chip');
  },
  eventKey(ev) {
    if (!draft || ev.defaultPrevented || ev.isComposing || ev.keyCode === 229) return;
    const { key, target } = ev, naming = target.id === 'event-name', choosing = naming && draft.panel === 'names', step = naming && { ArrowDown: 1, ArrowUp: -1 }[key];
    if (key === 'Escape') {
      ev.stopPropagation();
      if (!draft.panel) App.cancelEvent(); else { closePanel(); if (!naming) focus('.event-chip'); }
    } else if (step && !choosing) openNames();
    else if (step) { draft.active = Math.max(0, Math.min(document.querySelectorAll('.event-option').length - 1, draft.active + step)); redraw(); }
    // A held Enter picks a name, and must not go on to log it.
    else if (key !== 'Enter' || !choosing && !ev.repeat && target.id !== 'event-time') return;
    else if (!ev.repeat && choosing) document.querySelector('.event-option.focus')?.click();
    else if (!ev.repeat && App.checkEventTime()) { closePanel(); focus('.event-chip'); }
    ev.preventDefault();
  },
});

/** A press or focus elsewhere closes what stands open over the form. The calendar of its date belongs to it, and Log event uses it. */
const leavePanel = ({ target }) => { if (draft?.panel && !target.closest?.(`.pop,[aria-controls="event-${draft.panel}"],.event-form [type=submit]`)) closePanel(); };
document.addEventListener('mousedown', (event) => {
  // The name keeps focus while its list is used.
  if (event.target.closest?.('.event-names')) event.preventDefault();
  leavePanel(event);
});
document.addEventListener('focusin', leavePanel);
// The first press of a double-click may have picked the name, which the second one must not log.
document.addEventListener('click', (event) => { if (event.detail > 1 && event.target.closest?.('.event-form [type=submit]')) event.preventDefault(); });
document.addEventListener('scroll', fitPanel, true);
window.visualViewport?.addEventListener('resize', fitPanel);
