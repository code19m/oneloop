// @ts-check

/**
 * The time of a task's stages on one clock: a lane for each stage that the
 * task was in, with its work, its silence and its waiting where they passed,
 * and a mark where something failed.
 */

import { escapeHtml as esc } from '../../app/markup.js';
import { MINUTE, duration, minuteOf, minutesAt, paceAt, totalAt } from './clock.js';

/** @typedef {import('../../data/activity-mapper.js').ActivityEntry} ActivityEntry */
/** @typedef {import('../../data/activity-mapper.js').ActivityVisit} ActivityVisit */
/** @typedef {import('../../data/activity-mapper.js').Stage} Stage */
/** What the chart needs of the page: see `ActivityView`. @typedef {{visits:ActivityVisit[],now:number,instant:(at:number)=>string}} ChartView */
/** A stretch of one kind of time, in minutes. @typedef {{kind:Kind,start:number,end:number,runs:boolean}} Piece */

export const STAGES = /** @type {Record<Stage,string>} */ ({ plan: 'Plan', build: 'Build', test: 'Test', review: 'Review', ship: 'Ship' });
const stageNames = /** @type {Stage[]} */ (Object.keys(STAGES));
/** The kinds of a stage's time: their names and tones. */
const KINDS = { work: ['Work', 'is-work'], waiting: ['Waiting', 'is-waiting'], noActivity: ['No activity', 'is-silent'] };
/** @typedef {keyof typeof KINDS} Kind */
const kinds = /** @type {Kind[]} */ (Object.keys(KINDS));
export const SILENCE_TIP = 'Nothing logged for more than 2 hours';

/** Each kind of `time` in words, such as `Work 2h · Waiting 5m`. @param {Record<Kind,number>} time */
export const splitOf = (time) => kinds.filter((kind) => time[kind]).map((kind) => `${KINDS[kind][0]} ${duration(time[kind])}`).join(' · ');

/** The total of each kind of time, which names the colors of the chart. @param {ChartView} view */
export function legendHtml({ visits, now }) {
  const total = totalAt(visits.flatMap(({ entries }) => entries), now);
  return kinds.filter((kind) => total[kind]).map((kind) =>
    `<span class="${KINDS[kind][1]}"${kind === 'noActivity' ? ` data-tip="${esc(SILENCE_TIP)}"` : ''}><i></i>${KINDS[kind][0]} <b>${duration(total[kind])}</b></span>`).join(' ');
}

/** The stretches of `entries` in the order they passed: an entry's work, then its silence, then its waiting. @param {ActivityEntry[]} entries @param {number} now */
function piecesOf(entries, now) {
  const pieces = /** @type {Piece[]} */ ([]);
  for (const entry of entries) {
    const time = minutesAt(entry, now); let start = minuteOf(entry.at);
    for (const kind of /** @type {Kind[]} */ (['work', 'noActivity', 'waiting'])) {
      const end = start + time[kind], last = pieces.at(-1), runs = !!entry.running;
      if (end === start) continue;
      if (last?.kind === kind && last.end === start) { last.end = end; last.runs ||= runs; }
      else pieces.push({ kind, start, end, runs });
      start = end;
    }
  }
  return pieces;
}

/** The distances between the times on the axis, in minutes: from an hour to a year. */
const STEPS = [15, 30, 60, 120, 180, 360, 720, 1440, 2880, 7 * 1440, 14 * 1440, 28 * 1440, 91 * 1440, 364 * 1440], DAY = 1440;
const nameDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
/** The round times between two minutes, by the clock of the instance, at most five of them. @param {ChartView} view @param {number} from @param {number} until */
function ticksOf({ instant }, from, until) {
  const step = STEPS.find((minutes) => (until - from) / minutes <= 5) ?? (until - from) / 5;
  const local = (/** @type {number} */ minute) => minuteOf(Date.parse(`${instant(minute * MINUTE).replace(' ', 'T')}Z`));
  const ticks = [];
  for (let tick = from + step - local(from) % step; tick < until; tick += step) {
    // Where the clock changes for summer or winter, the next round time comes earlier or later.
    const off = local(tick) % step; tick -= off > step / 2 ? off - step : off;
    const time = local(tick);
    ticks.push({ tick, label: time % DAY ? instant(tick * MINUTE).slice(11, 16) : nameDay.format(time * MINUTE) });
  }
  return ticks;
}

/**
 * A time on the axis, `left` percent from its start. Beside either end, where
 * it would touch the stages ahead or the time that the chart ends at, it has
 * only its line, and a narrow chart also hides one that `is-late`.
 * @param {string} label @param {number} left
 */
const labelHtml = (label, left) => left < 4 || left > 87 ? '' : `<span${left > 78 ? ' class="is-late"' : ''} style="left:${left}%">${label}</span>`;

/** The chart, or nothing before the first stage. Each lane is a button that leads to the stage in the list. @param {ChartView} view */
export function chartHtml(view) {
  const { visits, now } = view, first = visits.find(({ place }) => place !== 'queue' && place !== 'done'), latest = visits.at(-1);
  if (!first || !latest) return '';
  // A task that is done, or waits in the queue again, has no time that goes on.
  const ended = latest.place === 'done' || latest.place === 'queue';
  const from = minuteOf(first.entries[0].at), until = Math.max(from + 1, minuteOf(ended ? latest.entries[0].at : now));
  const at = (/** @type {number} */ minute) => ((minute - from) * 100 / (until - from)).toFixed(2);
  const lanes = stageNames.map((stage) => {
    const times = visits.filter(({ place }) => place === stage), entries = times.flatMap((visit) => visit.entries);
    if (!times.length) return '';
    const time = totalAt(entries, now), pace = latest.place === stage ? paceAt(latest.entries, now) : undefined;
    const tip = [splitOf(time), times.length > 1 ? `${times.length} times` : ''].filter(Boolean).join(' · ');
    const pieces = piecesOf(entries, now).map(({ kind, start, end, runs }) =>
      `<i class="${KINDS[kind][1]}${runs ? ' is-running' : ''}" style="left:${at(start)}%;width:max(3px,calc(${((end - start) * 100 / (until - from)).toFixed(2)}% - 1px))"></i>`);
    const fails = entries.filter(({ failed }) => failed).map((entry) => `<i class="is-fail" style="left:${at(minuteOf(entry.at))}%"></i>`);
    // The name starts with the words that show, as voice control needs.
    const shown = duration(time.work || time.waiting || time.noActivity);
    const name = [[STAGES[stage], shown].filter(Boolean).join(' '), pace && 'current stage', tip].filter(Boolean).join(', ');
    return `<button type="button" class="stage-lane${pace ? ' is-current' : ''}" data-stage="${esc(stage)}" aria-label="${esc(name)}"${tip ? ` data-tip="${esc(tip)}"` : ''}><span>${STAGES[stage]}${
      pace ? `<span class="stage-now is-${pace}"></span>` : ''}</span> <b${time.work || !time.waiting ? '' : ' class="is-waited"'}>${shown || '–'}</b><span class="stage-track">${pieces.join('')}${fails.join('')}</span></button>`;
  });
  const reached = Math.max(...stageNames.map((stage, index) => visits.some(({ place }) => place === stage) ? index : -1));
  const ahead = ended ? [] : stageNames.slice(reached + 1).map((stage) => STAGES[stage]), ticks = ticksOf(view, from, until);
  const end = ended ? view.instant(latest.entries[0].at).slice(11, 16) : 'Now';
  return `<div class="activity-chart" role="group" aria-label="Time by stage"><div class="chart-grid" aria-hidden="true">${
    ticks.map(({ tick }) => `<i style="left:${at(tick)}%"></i>`).join('')}${ended ? '' : '<i class="is-now"></i>'}</div>${lanes.join('')}<div class="chart-axis" aria-hidden="true"><span>${ahead.join(' · ')}</span><div>${
    ticks.map(({ tick, label }) => labelHtml(label, Number(at(tick)))).join('')}<span class="is-end${ended ? '' : ' is-now'}">${end}</span></div></div></div>`;
}
