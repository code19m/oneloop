// @ts-check

/**
 * A task's activity on its page: the work and the waiting of each stage, and
 * one list of everything that happened, oldest first. The list has a row for
 * each time the task was in a stage, which opens to its events. The comments,
 * as the view draws them, stand among the events where they were written.
 */

import { UIAction, escapeHtml as esc } from '../../app/markup.js';
import { UIMotion } from '../../app/motion.js';
import { fadeOutRows, patchInPlace, placeRows } from '../../app/rows.js';
import { linkText } from '../../app/text-links.js';
import { elementFrom } from '../../app/trusted-types.js';
import { MINUTE, duration, minuteOf, minutesAt, paceAt, totalAt } from './clock.js';

/** @typedef {import('../../data/activity-mapper.js').ActivityEntry} ActivityEntry */
/** @typedef {import('../../data/activity-mapper.js').ActivityVisit} ActivityVisit */
/** @typedef {import('../../data/activity-mapper.js').Stage} Stage */
/**
 * What the page shows. `scope` names the person and the task, `now` is the
 * server's time and `instant` writes a time as `YYYY-MM-DD HH:MM:SS`. While
 * older comments aren't read, `commentsFrom` is the first one that is: those
 * before it show only because a reply or a link leads to them.
 * `sizeComments` folds the long comments once their rows are on the page, and
 * `taskLink` is the address of the task that a key in a note names.
 * @typedef {{
 *   scope:string, taskId:string, loaded:boolean, error:boolean, visits:ActivityVisit[], now:number,
 *   comments:{id:string,ts:number,html:()=>string}[], commentsFrom:{id:string,ts:number}|null,
 *   sizeComments:()=>void, taskLink:(key:string)=>string|null, instant:(at:number)=>string, nameOf:(entry:ActivityEntry)=>string|null, removable:(entry:ActivityEntry)=>boolean,
 * }} ActivityView
 */
/**
 * A visit as the list shows it: `own` when its row is its first entry, the
 * task's creation or its move to Done, and the entries inside it. An entry
 * with a note is also inside, where the note shows in full.
 * @typedef {ActivityVisit & {name:string,own:boolean,inside:ActivityEntry[]}} ShownVisit
 */
/** A row of the list, and a comment's markup only once it is needed. @typedef {{key:string,html:string|(()=>string)}} Row */

export const STAGES = /** @type {Record<Stage,string>} */ ({ plan: 'Plan', build: 'Build', test: 'Test', review: 'Review', ship: 'Ship' });
/** The kinds of a stage's time: their names and tones. */
const KINDS = { work: ['Work', 'is-work'], waiting: ['Waiting', 'is-waiting'], noActivity: ['No activity', 'is-silent'] };
const kinds = /** @type {(keyof typeof KINDS)[]} */ (Object.keys(KINDS));
const SILENCE_TIP = 'Nothing logged for more than 2 hours';
/** A visit that opens with more events than `MANY` shows the last `RECENT`. */
const MANY = 12, RECENT = 10;

const SHAPES = {
  queue: '<circle cx="8" cy="8" r="5.6" stroke-dasharray="2.2 2.2"/>',
  plan: '<path d="M5.8 4h7.4M5.8 8h7.4M5.8 12h7.4M2.8 4h.01M2.8 8h.01M2.8 12h.01"/>',
  build: '<path d="M5.4 4.6 2 8l3.4 3.4M10.6 4.6 14 8l-3.4 3.4"/>',
  test: '<path d="M6 2h4M6.8 2v4.2L3.2 12.6A1 1 0 0 0 4.1 14h7.8a1 1 0 0 0 .9-1.4L9.2 6.2V2M5 10h6"/>',
  review: '<path d="M1.6 8S4 3.8 8 3.8 14.4 8 14.4 8 12 12.2 8 12.2 1.6 8 1.6 8Z"/><circle cx="8" cy="8" r="1.9"/>',
  ship: '<path d="M8 10.4V2.6M4.8 5.6 8 2.4l3.2 3.2M2.6 13.4h10.8"/>',
  done: '<path d="m3.6 8.4 3 3 5.8-6.6"/>',
  waiting: '<path d="M4.4 2h7.2M4.4 14h7.2M5.2 2v2.2L8 8l2.8-3.8V2M5.2 14v-2.2L8 8l2.8 3.8V14"/>',
  event: '<path d="M8 1.8v2.8M8 11.4v2.8"/><circle cx="8" cy="8" r="3.4"/>',
  open: '<path d="m6 4 4 4-4 4"/>',
  remove: '<path d="M4 4l8 8M12 4l-8 8"/>',
};
/** An icon of the activity. @param {keyof typeof SHAPES} name @param {number} [size] */
export const activityIcon = (name, size = 15) => `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SHAPES[name]}</svg>`;

// ---------- what is open ----------

/**
 * What the person opened, by the ids of its entries: they stay when an
 * earlier event joins a visit or its first one goes. `hidden` are the entries
 * behind "Show earlier events", and `seen` those that showed before.
 */
const nothingOpen = (scope = '') => ({ scope, open: new Set(), hidden: new Set(), seen: new Set() });
let folds = nothingOpen();
/** The visits on the page, and the markup each row was drawn from. */
let shown = /** @type {ShownVisit[]} */ ([]), drawn = /** @type {Map<string,string>} */ (new Map());
/** The page's functions, which it installs with the controls. @type {{refresh:()=>void}|null} */
let bridge = null;
/** @type {ReturnType<typeof setTimeout>|undefined} */ let minuteTimer;

const isOpen = (/** @type {ShownVisit} */ visit) => visit.entries.some((entry) => folds.open.has(entry.id));
/** How many events of an open visit wait behind "Show earlier events": those before the first that shows. @param {ShownVisit} visit */
const hiddenIn = (visit) => Math.max(0, visit.inside.findIndex((entry) => !folds.hidden.has(entry.id)));

/** @param {ShownVisit} visit */
function openVisit(visit) {
  if (isOpen(visit)) return;
  for (const entry of visit.entries) folds.open.add(entry.id);
  if (visit.inside.length > MANY) for (const entry of visit.inside.slice(0, -RECENT)) folds.hidden.add(entry.id);
}

/** @param {ShownVisit} visit */
function closeVisit(visit) {
  for (const entry of visit.entries) { folds.open.delete(entry.id); folds.hidden.delete(entry.id); }
}

/** The visits of `view` as the list shows them. The latest one opens by itself, and nothing closes by itself. @param {ActivityView} view */
function prepare(view) {
  if (folds.scope !== view.scope) folds = nothingOpen(view.scope);
  shown = view.visits.map((visit, index) => {
    const created = visit.place === 'queue' && index === 0, own = created || visit.place === 'done';
    const name = created ? 'Created' : { ...STAGES, queue: 'Queue', done: 'Done' }[visit.place];
    return { ...visit, name, own, inside: own && !visit.entries[0].note ? visit.entries.slice(1) : visit.entries };
  });
  shown.forEach((visit, index) => {
    if (index === shown.length - 1 && !visit.entries.some((entry) => folds.seen.has(entry.id))) openVisit(visit);
    for (const entry of visit.entries) { if (isOpen(visit)) folds.open.add(entry.id); folds.seen.add(entry.id); }
  });
  return shown;
}

/**
 * Open the visit of the entry that `find` picks, so that the entry shows.
 * Returns its row, or null when the activity doesn't have it.
 * @param {(entry:ActivityEntry)=>boolean} find
 */
export function openEntry(find) {
  const visit = shown.find((item) => item.entries.some(find)), entry = visit?.entries.find(find);
  if (!visit || !entry) return null;
  openVisit(visit); folds.hidden.delete(entry.id); bridge?.refresh();
  return activityRow(`${visit.inside.includes(entry) ? 'event' : 'visit'}-${entry.id}`);
}

// ---------- markup ----------

const DAY = 86_400_000;
const nameDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
const nameDayAndYear = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
/** A day's heading: Today, Yesterday, or such as Mon, Dec 21. @param {string} day @param {string} today both as `YYYY-MM-DD` */
function dayName(day, today) {
  const at = Date.parse(day), age = (Date.parse(today) - at) / DAY;
  if (age === 0 || age === 1) return age ? 'Yesterday' : 'Today';
  return (day.slice(0, 4) === today.slice(0, 4) ? nameDay : nameDayAndYear).format(at);
}

const clock = (/** @type {ActivityView} */ view, /** @type {number} */ at) => view.instant(at).slice(11, 16);
/** @param {ActivityView} view @param {number} at @param {number|null} [loggedAt] when someone logged it, which the tip says once that was later */
function timeHtml(view, at, loggedAt = null) {
  const exact = view.instant(at), logged = loggedAt !== null && minuteOf(loggedAt) > minuteOf(at) ? view.instant(loggedAt) : '';
  const later = logged && ` · logged ${logged.slice(0, 10) === exact.slice(0, 10) ? logged.slice(11, 16) : logged}`;
  return `<time class="feed-time" datetime="${new Date(at).toISOString()}" data-tip="${esc(exact + later)}">${clock(view, at)}</time>`;
}

const workHtml = (/** @type {number} */ minutes) => `<span class="feed-work">${minutes ? `<span class="sr-only">Work </span>${duration(minutes)}` : ''}</span>`;
const waitingHtml = (/** @type {number} */ minutes) => `<span class="waiting-time">${minutes ? `${activityIcon('waiting', 12)}<span class="sr-only">Waiting </span>${duration(minutes)}` : ''}</span>`;
const silentHtml = (/** @type {number} */ minutes) => minutes ? ` <span class="silent-time">${activityIcon('queue', 12)}<span class="sr-only">No activity </span>${duration(minutes)}</span>` : '';
const noteHtml = (/** @type {ActivityEntry} */ entry, note = esc(entry.note)) => note && ` <bdi class="feed-note">${note}</bdi>`;
/** What happened. `note` is the note's markup, once it isn't its bare text. @param {ActivityEntry} entry @param {string} [note] */
const whatHtml = (entry, note) => `<span class="feed-what${entry.failed ? ' is-failed' : ''}"><bdi>${esc(entry.text)}</bdi>${noteHtml(entry, note)}</span>`;

/** The Inbox leads to a block, whose row then takes focus. @param {ActivityEntry} entry */
const targetAttribute = (entry) => entry.blockId ? ' tabindex="-1"' : '';

/** Who did it, and through which app. The tip has the whole of it once it is cut off. @param {ActivityView} view @param {ActivityEntry} entry */
function whoHtml(view, entry) {
  const name = view.nameOf(entry), via = entry.app ? ` via ${entry.app}` : '';
  return name ? ` <span class="feed-who" data-tip="${esc(name + via)}" data-tip-overflow>${esc(name)}${via && `<i>${esc(via)}</i>`}</span>` : '';
}
const sameWho = (/** @type {ActivityEntry|null} */ a, /** @type {ActivityEntry} */ b) => !!a && a.who === b.who && a.name === b.name && a.app === b.app;

/** One line says what a closed visit came to: the last event that someone logged, else the last thing its card did. @param {ShownVisit} visit */
const outcomeOf = ({ entries }) => entries.findLast((entry) => entry.kind === 'event') ?? entries.findLast((entry) => entry.kind === 'card') ?? entries[0];

/** @param {ActivityView} view @param {ShownVisit} visit @param {{said:ActivityEntry|null,last:boolean}} place `said` is who the open row above names */
function visitRow(view, visit, { said, last }) {
  const { place, name, own, entries: [first] } = visit, opens = visit.inside.length > 0, open = opens && isOpen(visit);
  const time = totalAt(visit.entries, view.now), pace = paceAt(visit.entries, view.now);
  const detail = own ? whoHtml(view, first) + (open ? '' : noteHtml(first)) : !open ? whatHtml(outcomeOf(visit)) : sameWho(said, first) ? '' : whoHtml(view, first);
  // Under an open visit, its first event shows the time that it began.
  const began = open && visit.inside[0] === first && !hiddenIn(visit) ? '<span class="feed-time"></span>' : timeHtml(view, first.at, first.loggedAt);
  const state = [['queue', 'done'].includes(place) && `is-${place}`, opens && 'can-open', open && 'is-open', last && 'is-last', pace && `is-now is-${pace}`, !detail && !time.noActivity && 'is-bare'].filter(Boolean);
  return `<div class="${['feed-row', 'feed-visit', ...state].join(' ')}" data-feed-key="visit-${esc(first.id)}"${opens ? ` data-visit="${esc(first.id)}"` : ''}${own ? targetAttribute(first) : ''}>${
    opens ? `<button type="button" class="feed-toggle" aria-expanded="${open}" aria-label="${name}, ${clock(view, first.at)}"></button>` : ''
  }<span class="feed-node">${activityIcon(pace === 'waiting' ? 'waiting' : place)}</span><b class="feed-stage">${name}</b>${began}<span class="feed-chevron">${opens ? activityIcon('open', 12) : ''}</span><span class="feed-main">${detail}${silentHtml(time.noActivity)}</span>${
    time.queued ? `<span class="feed-queue">In queue ${duration(time.queued)}</span>` : workHtml(time.work)}${waitingHtml(time.waiting)}</div>`;
}

/** @param {ActivityView} view @param {ActivityEntry} entry @param {{timed:boolean,said:ActivityEntry}} visit whether its events show their times, and who its row names */
function eventRow(view, entry, { timed, said }) {
  const time = minutesAt(entry, view.now), waiting = time.waiting > 0 || entry.running === 'waiting';
  const remove = view.removable(entry) ? `<button type="button" class="feed-remove" aria-label="Remove ${esc(entry.text)}, ${clock(view, entry.at)}" title="Remove" ${UIAction('removeEvent', view.taskId, entry.id)}>${activityIcon('remove', 14)}</button>` : '';
  return `<div class="feed-row feed-event${waiting ? ' is-waiting' : ''}${entry.failed ? ' is-failed' : ''}" data-feed-key="event-${esc(entry.id)}"${targetAttribute(entry)}>${
    timeHtml(view, entry.at, entry.loggedAt)}<span class="feed-dot"><i></i></span><span class="feed-main">${whatHtml(entry, linkText(entry.note, view.taskLink))}${sameWho(said, entry) ? '' : whoHtml(view, entry)}${remove}</span>${workHtml(timed ? time.work : 0)}${waitingHtml(timed ? time.waiting : 0)}</div>`;
}

/** The `minutes` since `at` without another event after `entry`. @param {ActivityView} view @param {ActivityEntry} entry @param {number} at @param {number} minutes */
const silenceRow = (view, entry, at, minutes) => `<div class="feed-row feed-event is-silent" data-feed-key="silence-${esc(entry.id)}">${timeHtml(view, at)}<span class="feed-dot">${activityIcon('queue', 10)}</span><span class="feed-main"><span class="feed-what" data-tip="${esc(SILENCE_TIP)}">No activity</span></span><span class="feed-work">${duration(minutes)}</span><span class="waiting-time"></span></div>`;

/**
 * Until when a comment stands before `entry`, as on the server: a time that
 * someone gave to the minute leaves room for what was written within it, but
 * nothing happened after it was logged.
 * @param {ActivityEntry} entry
 */
const commentsUntil = ({ at, loggedAt }) => loggedAt === null ? at : Math.min(at % MINUTE ? at : at + MINUTE - 1, loggedAt);

/** The rows of the list. @param {ActivityView} view @param {ShownVisit[]} visits @returns {Row[]} */
function feedRows(view, visits) {
  const rows = /** @type {Row[]} */ ([]), today = view.instant(view.now).slice(0, 10), foldable = visits.filter((visit) => visit.inside.length);
  const allOpen = foldable.every((visit) => isOpen(visit) && !hiddenIn(visit));
  const foldAll = foldable.length > 1 ? `<button type="button" class="feed-fold-all" data-fold-all="${esc(allOpen ? 'close' : 'open')}">${allOpen ? 'Collapse all' : 'Expand all'}</button>` : '';
  let day = '', next = 0, from = view.commentsFrom, said = /** @type {ActivityEntry|null} */ (null);
  /** Add a row under the heading of its day. @param {number} at @param {string} key @param {Row['html']} html */
  const add = (at, key, html) => {
    const date = view.instant(at).slice(0, 10);
    if (date !== day) rows.push({ key: `day-${date}`, html: `<div class="feed-day" data-feed-key="day-${esc(date)}"><h3>${dayName(date, today)}</h3>${day ? '' : foldAll}</div>` });
    day = date; rows.push({ key, html });
  };
  /** Add the comments that were written until `until`. @param {number} until */
  const addComments = (until) => {
    for (let comment; (comment = view.comments[next]) && comment.ts <= until; next++) {
      if (from && (comment.ts - from.ts || comment.id.localeCompare(from.id)) >= 0) {
        // The key keeps this button across refreshes, so a click that spans a live update still lands.
        add(comment.ts, 'older-comments', `<div class="feed-older" data-feed-key="older-comments"><button type="button" class="btn quiet" ${UIAction('loadOlderComments', view.taskId)}>Load older comments</button></div>`);
        from = null;
      }
      add(comment.ts, `comment-${comment.id}`, comment.html);
    }
  };
  visits.forEach((visit, index) => {
    const [first] = visit.entries, open = isOpen(visit);
    // Nothing was written before the task was created.
    if (index) addComments(commentsUntil(first));
    add(first.at, `visit-${first.id}`, visitRow(view, visit, { said, last: index === visits.length - 1 }));
    said = open || visit.own ? first : null;
    if (!open) return;
    const hidden = hiddenIn(visit);
    if (hidden) rows.push({ key: `earlier-${first.id}`, html: `<div class="feed-row feed-event feed-earlier" data-feed-key="earlier-${esc(first.id)}"><button type="button" data-earlier="${esc(first.id)}">Show ${hidden} earlier ${hidden === 1 ? 'event' : 'events'}</button></div>` });
    // One time would only repeat the visit's own.
    const timed = visit.inside.flatMap((entry) => { const time = minutesAt(entry, view.now); return [time.work + time.waiting, time.noActivity]; }).filter(Boolean).length > 1;
    // An event's silence starts hours after it, so changes can stand between the two.
    let silent = /** @type {{entry:ActivityEntry,at:number,minutes:number}|null} */ (null);
    /** @param {number} until */
    const addSilence = (until) => {
      if (!silent || silent.at > until) return;
      const { entry, at, minutes } = silent;
      addComments(at); add(at, `silence-${entry.id}`, silenceRow(view, entry, at, minutes));
      silent = null;
    };
    for (const entry of visit.inside.slice(hidden)) {
      addSilence(entry.at); addComments(commentsUntil(entry));
      add(entry.at, `event-${entry.id}`, eventRow(view, entry, { timed, said: first }));
      const { noActivity } = minutesAt(entry, view.now);
      if (noActivity && entry.silentAt !== null) silent = { entry, at: entry.silentAt, minutes: noActivity };
    }
    addSilence(Infinity);
  });
  addComments(Infinity);
  return rows;
}

/** The time of all stages and of each one, over the list. @param {ActivityView} view @param {ShownVisit[]} visits */
function summaryHtml(view, visits) {
  const timeOf = (/** @type {ShownVisit[]} */ times) => totalAt(times.flatMap((visit) => visit.entries), view.now), total = timeOf(visits);
  const stages = /** @type {Stage[]} */ (Object.keys(STAGES)).map((stage) => {
    const times = visits.filter((visit) => visit.place === stage);
    return { stage, count: times.length, time: timeOf(times) };
  });
  const latest = visits.at(-1), pace = latest && paceAt(latest.entries, view.now);
  const longest = Math.max(1, ...stages.map(({ time }) => time.work + time.waiting + time.noActivity));
  const legend = kinds.filter((kind) => total[kind]).map((kind) => {
    const [name, tone] = KINDS[kind];
    return `<span class="${tone}"${kind === 'noActivity' ? ` data-tip="${esc(SILENCE_TIP)}"` : ''}><i></i>${name} <b>${duration(total[kind])}</b></span>`;
  });
  const cells = stages.map(({ stage, count, time }) => {
    const label = `${activityIcon(stage, 14)}<span>${STAGES[stage]}</span>`;
    if (!count) return `<div class="stage-cell"><span class="stage-label">${label}</span></div>`;
    const tip = [...kinds.filter((kind) => time[kind]).map((kind) => `${KINDS[kind][0]} ${duration(time[kind])}`), ...(count > 1 ? [`${count} times`] : [])].join(' · ');
    const bar = kinds.filter((kind) => time[kind]).map((kind) => `<i class="${KINDS[kind][1]}" style="flex-basis:${(time[kind] * 100 / longest).toFixed(2)}%"></i>`);
    const now = latest?.place === stage ? pace : null, name = [STAGES[stage], now && 'current stage', tip].filter(Boolean).join(', ');
    return `<button type="button" class="stage-cell" data-stage="${esc(stage)}" aria-label="${esc(name)}"${tip ? ` data-tip="${esc(tip)}"` : ''}><span class="stage-label">${label}${count > 1 ? ` <small>${count}×</small>` : ''}${
      now ? ` <span class="stage-now is-${now}"></span>` : ''}</span> <b>${time.work ? duration(time.work) : '–'}</b> ${total.waiting ? waitingHtml(time.waiting) : ''}<span class="stage-bar">${bar.join('')}</span></button>`;
  });
  const retry = `<button type="button" class="btn quiet" ${UIAction('retryTaskActivity', view.taskId)}>Retry</button>`;
  const notice = view.error ? `<div class="access-note" role="alert">Could not ${visits.length ? 'refresh' : 'load'} activity. ${retry}</div>` : view.loaded ? '' : '<div class="access-note" role="status">Loading activity…</div>';
  return `<div class="activity-summary"><div class="activity-heading"><h2>Activity</h2><div class="activity-legend">${legend.join(' ')}</div></div>${
    stages.some(({ count }) => count) ? `<div class="activity-stages" role="group" aria-label="Time by stage">${cells.join('')}</div>` : ''}${notice}</div>`;
}

/** Whether some row of the list has a waiting time: then these times get a column. @param {ActivityView} view @param {ShownVisit[]} visits */
const hasWaiting = (view, visits) => visits.some((visit) => totalAt(visit.entries, view.now).waiting);
const sourceOf = (/** @type {Row} */ row) => typeof row.html === 'function' ? row.html() : row.html;

/** The activity section's summary and list. @param {ActivityView} view */
export function activityHtml(view) {
  const visits = prepare(view), rows = feedRows(view, visits);
  drawn = new Map(rows.map((row) => [row.key, sourceOf(row)]));
  runClock(view);
  return `${summaryHtml(view, visits)}<div class="activity-feed${hasWaiting(view, visits) ? ' has-waiting' : ''}">${[...drawn.values()].join('')}</div>`;
}

// ---------- the page ----------

const feedOnPage = () => /** @type {HTMLElement|null} */ (document.querySelector('.task-page .activity-feed'));
const rowsOf = (/** @type {Element} */ feed) => /** @type {HTMLElement[]} */ ([...feed.children]).filter((row) => row.dataset.feedKey);
/** The row that `key` names. @param {string|null|undefined} key */
const activityRow = (key) => { const feed = feedOnPage(); return feed && rowsOf(feed).find((row) => row.dataset.feedKey === key) || null; };

/**
 * What the person looks at on `page` while the list changes: the comment box
 * that they write in or, once the list begins above the view, the first row in
 * view of those that `stay`.
 * @param {Element} page @param {Element} feed @param {HTMLElement[]} stay
 */
function lookedAt(page, feed, stay) {
  const view = page.getBoundingClientRect(), shows = (/** @type {Element} */ element) => { const { top, bottom } = element.getBoundingClientRect(); return bottom > view.top && top < view.bottom; };
  const box = /** @type {HTMLElement|null|undefined} */ (document.activeElement?.closest('.comment-composer-home'));
  if (box && shows(box)) return box;
  return feed.getBoundingClientRect().top < view.top ? stay.find(shows) : undefined;
}

/**
 * Show `view` where the page shows its task. Rows that stay keep their
 * elements, so focus and a pressed button survive. Comments stay as they
 * are, unless `comments` says that they may have changed. What the person
 * looks at keeps its place on screen, as in a chat: what changed above it
 * moves up instead of pushing it down.
 * @param {ActivityView} view @param {{comments?:boolean}} [options]
 */
export function refreshActivity(view, { comments = false } = {}) {
  const feed = feedOnPage(), summary = feed?.previousElementSibling, page = feed?.closest('.task-page');
  if (!feed || !summary || !page) return;
  const active = /** @type {HTMLElement|null} */ (document.activeElement), focusedRow = /** @type {HTMLElement|null} */ (feed.contains(active) ? active?.closest('[data-feed-key]') : null);
  const { scrollTop } = page, listRect = feed.getBoundingClientRect(), places = UIMotion.rows(feed, '[data-feed-key]', 'data-feed-key'), before = rowsOf(feed), existing = new Map(before.map((row) => [row.dataset.feedKey, row]));
  const visits = prepare(view), replaced = /** @type {HTMLElement[]} */ ([]), sources = new Map(), changes = /** @type {(()=>void)[]} */ ([]);
  let commentsDrawn = false;
  const rows = feedRows(view, visits).map((row) => {
    const { key } = row, old = existing.get(key), comment = typeof row.html === 'function';
    if (old && comment && !comments) { sources.set(key, drawn.get(key)); return old; }
    const source = sourceOf(row); sources.set(key, source);
    if (old && drawn.get(key) === source) return old;
    const next = elementFrom(source);
    if (old && !comment) { changes.push(() => patchInPlace(old, next)); return old; }
    // An edit that goes on keeps its caret. What else changed in its comment shows after it.
    if (old?.querySelector('#cmtIn') && next.querySelector('#cmtIn')) { sources.set(key, drawn.get(key)); return old; }
    if (old) replaced.push(next);
    commentsDrawn ||= comment;
    return next;
  });
  drawn = sources;
  const gone = /** @type {[Element,DOMRect|undefined][]} */ (before.filter((row) => !sources.has(row.dataset.feedKey)).map((row) => [row, places.get(row.dataset.feedKey ?? null)]));
  const placeOf = (/** @type {Element} */ element) => element.getBoundingClientRect().top + page.scrollTop;
  const held = lookedAt(page, feed, before.filter((row) => sources.has(row.dataset.feedKey))), heldAt = held && placeOf(held);
  patchInPlace(summary, elementFrom(summaryHtml(view, visits)));
  feed.classList.toggle('has-waiting', hasWaiting(view, visits));
  for (const change of changes) change();
  placeRows(feed, rows);
  // Long comments fold before what the person looks at and the focus get their places back.
  if (commentsDrawn) view.sizeComments();
  const now = held?.isConnected ? held : activityRow(held?.dataset.feedKey), moved = now && heldAt !== undefined ? placeOf(now) - heldAt : 0;
  if (rows.length <= 100) replaced.forEach((row) => UIMotion.fade(row));
  if (active && focusedRow) keepFocus(active, focusedRow, before);
  // At the end of the page, a list that got shorter moved the page at once. It moves along with the list instead.
  if (Math.abs(moved) < 1) UIMotion.height(feed, listRect.height);
  // Any write ends a scroll that is still on its way, such as to what an Inbox item leads to.
  if (page.scrollTop !== scrollTop + moved) page.scrollTop = scrollTop + moved;
  if (gone.length <= 20) fadeOutRows(feed, gone, { listRect: feed.getBoundingClientRect(), viewport: feed.closest('.content')?.getBoundingClientRect(), height: listRect.height });
  UIMotion.reflow(feed, '[data-feed-key]', 'data-feed-key', places);
  runClock(view);
}

/** The links and buttons of `row` that look and lead like `control`. @param {Element|null|undefined} row @param {HTMLElement} control */
const alike = (row, control) => /** @type {HTMLElement[]} */ ([...row?.querySelectorAll('a,button') ?? []]).filter((item) => item.className === control.className && item.getAttribute('href') === control.getAttribute('href'));

/**
 * Give focus back to `active`, which was in `row`: to it, to its like in the
 * row drawn anew, or once that is gone, to the nearest button above that takes
 * nothing away, else to the first thing in the list that takes focus.
 * @param {HTMLElement} active @param {HTMLElement} row @param {HTMLElement[]} before the rows as they were
 */
function keepFocus(active, row, before) {
  let target = /** @type {HTMLElement|null|undefined} */ (active);
  if (!active.isConnected) {
    const above = before.slice(0, before.indexOf(row) + 1).map((item) => activityRow(item.dataset.feedKey)), again = above.at(-1);
    target = active.matches('[data-comment]') ? again?.querySelector('[data-comment]') : alike(again, active)[alike(row, active).indexOf(active)];
    target ??= above.map((item) => /** @type {HTMLElement|null|undefined} */ (item?.querySelector('button:not(.feed-remove,[hidden])'))).findLast(Boolean) ?? feedOnPage()?.querySelector('button,[data-comment]');
  }
  target?.focus({ preventScroll: true });
}

/** Count on at the start of the next minute, while time runs. @param {ActivityView} view */
function runClock(view) {
  clearTimeout(minuteTimer);
  if (shown.some((visit) => visit.entries.some((entry) => entry.running))) minuteTimer = setTimeout(() => { if (feedOnPage()) bridge?.refresh(); }, MINUTE - view.now % MINUTE);
}

/** Open or close what the person pressed in the activity's list. `refresh` shows it again. @param {Document} doc @param {{refresh:()=>void}} page */
export function installActivityControls(doc, page) {
  bridge = page;
  doc.addEventListener('click', (event) => {
    const control = /** @type {HTMLElement|null|undefined} */ (/** @type {Element} */ (event.target).closest?.('[data-visit],[data-earlier],[data-fold-all],[data-stage]'));
    if (!control) return;
    const { visit: opened, earlier, foldAll, stage } = control.dataset, visit = shown.find(({ entries: [first] }) => first.id === (opened ?? earlier));
    const pressed = shown.filter(({ place }) => place === stage);
    if (opened && visit) isOpen(visit) ? closeVisit(visit) : openVisit(visit);
    else if (earlier) for (const entry of visit?.entries ?? []) folds.hidden.delete(entry.id);
    else if (foldAll === 'close') shown.forEach(closeVisit);
    else if (foldAll) { shown.forEach(openVisit); folds.hidden.clear(); }
    else pressed.forEach(openVisit);
    page.refresh();
    if (!stage) return;
    // Every time in the stage shows for a moment, and the page goes to the first, with its events.
    const rows = pressed.map(({ entries: [first] }) => activityRow(`visit-${first.id}`)), last = pressed[0]?.inside.at(-1);
    rows.forEach((row) => row && UIMotion.flash(row)); UIMotion.scrollInTask(rows[0], { end: last && activityRow(`event-${last.id}`) });
    /** @type {HTMLElement|null|undefined} */ (rows[0]?.querySelector('.feed-toggle'))?.focus({ preventScroll: true });
  });
  // A held Enter would go on to press what has the focus by then.
  doc.addEventListener('keydown', (event) => { if (event.repeat && event.key === 'Enter' && /** @type {Element} */ (event.target).closest?.('.activity-feed button')) event.preventDefault(); });
}
