// @ts-check

/**
 * The time of a task's activity. The server counts it; the time of the entry
 * that still runs goes on here while its page is open.
 */

/** @typedef {import('../../data/activity-mapper.js').ActivityEntry} ActivityEntry */
/** @typedef {import('../../data/activity-mapper.js').ActivityVisit} ActivityVisit */
/** @typedef {import('../../data/activity-mapper.js').Minutes} Minutes */
/** @typedef {import('../../data/activity-mapper.js').Stage} Stage */

export const MINUTE = 60_000;

/** The minute that `at` falls in. Times count in whole minutes, so they add up. @param {number} at */
export const minuteOf = (at) => Math.floor(at / MINUTE);

/** `minutes` in the two largest units, such as `34m`, `15h 27m` or `2d 3h`. Less than one says nothing. @param {number} minutes */
export function duration(minutes) {
  const hours = Math.floor(minutes / 60);
  const units = hours < 48 ? [[hours, 'h'], [minutes % 60, 'm']] : [[Math.floor(hours / 24), 'd'], [hours % 24, 'h']];
  return units.filter(([count]) => count).map(([count, unit]) => `${count}${unit}`).join(' ');
}

/** The minutes of `entry` at `now`. @param {ActivityEntry} entry @param {number} now @returns {Minutes} */
export function minutesAt(entry, now) {
  if (!entry.running) return entry.minutes;
  const took = Math.max(0, minuteOf(now) - minuteOf(entry.at)), time = { work: 0, waiting: 0, noActivity: 0, queued: 0 };
  time[entry.running] = took;
  if (entry.running === 'work' && entry.silentAt !== null) {
    time.work = Math.min(took, minuteOf(entry.silentAt) - minuteOf(entry.at));
    time.noActivity = took - time.work;
  }
  return time;
}

/** The minutes of all `entries` at `now`. @param {ActivityEntry[]} entries @param {number} now */
export function totalAt(entries, now) {
  const total = { work: 0, waiting: 0, noActivity: 0, queued: 0 };
  for (const entry of entries) {
    const time = minutesAt(entry, now);
    for (const kind of /** @type {(keyof Minutes)[]} */ (Object.keys(total))) total[kind] += time[kind];
  }
  return total;
}

/** How time passes since the entry that runs, when `entries` have it: `silent` once its work stopped counting. @param {ActivityEntry[]} entries @param {number} now */
export function paceAt(entries, now) {
  const running = entries.find((entry) => entry.running);
  return running && (minutesAt(running, now).noActivity ? 'silent' : running.running);
}
