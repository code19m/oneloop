// @ts-check

import {secondsToMilliseconds} from './time.js';
import {statusLabel} from './wire.js';

/**
 * Whole minutes, by how they passed. The queue belongs to no stage.
 * @typedef {{work:number,waiting:number,noActivity:number,queued:number}} Minutes
 * @typedef {'plan'|'build'|'test'|'review'|'ship'} Stage
 */
/**
 * One thing that happened to a task: an event that someone logged, a move or
 * a block of its card, or another change, which takes no time. `minutes` ran
 * until the next entry; those of the `running` one go on. `silentAt` is when
 * its work stops counting as work. `block` says that it started or ended a
 * block of the card, which `blockId` names.
 * @typedef {{
 *   id:string, kind:'event'|'card'|'change', text:string, note:string, failed:boolean, at:number, loggedAt:number|null,
 *   who:string|null, name:string|null, app:string|null, revision:number|null, blockId:string|null, block:'start'|'end'|null,
 *   minutes:Minutes, silentAt:number|null, running:'queued'|'work'|'waiting'|null,
 * }} ActivityEntry
 */
/** One time that a task was in a place. @typedef {{place:Stage|'queue'|'done',entries:ActivityEntry[]}} ActivityVisit */

/** Text that people wrote, without the characters that turn the direction of what follows. @param {unknown} value */
const plain = (value) => String(value ?? '').replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');

const BLOCKS = /** @type {Record<string,'start'|'end'>} */ ({ 'task.blocked': 'start', 'task.unblocked': 'end', 'task.unblocked_and_completed': 'end' });

/** What a change of a task's field says, with the names the projection has. A place that is gone goes without its name. */
function fieldText(event, roadmap) {
  const epic = (id) => roadmap.epics?.find((item) => item.id === id)?.title;
  switch (event.fieldKey) {
    case 'trackId': return `Moved to ${roadmap.tracks?.find((track) => track.id === event.after)?.name ?? 'another track'}`;
    case 'epicId':
      if (event.after == null) return `Removed from ${epic(event.before) ?? 'its epic'}`;
      return `${event.before == null ? 'Added' : 'Moved'} to ${epic(event.after) ?? 'an epic'}`;
    case 'deadline': return 'Changed the deadline';
    default: return `Edited the ${event.fieldKey ?? 'task'}`;
  }
}

/** What a change of a task or its card says, with the text that someone wrote about it as its note. @returns {[text:string,note?:string]} */
function changeText(event, userName, roadmap) {
  const file = event.metadata?.name ?? 'a file';
  switch (event.eventType) {
    case 'task.created': return ['Created'];
    case 'task.moved': return [`Moved to ${statusLabel(event.after)}`];
    case 'task.blocked': return ['Blocked', event.after?.reason];
    case 'task.block.reason.updated': return ['Edited the block reason', event.after?.reason];
    case 'task.unblocked': return ['Unblocked', event.after?.resolution];
    case 'task.unblocked_and_completed': return ['Unblocked and completed', event.after?.resolution];
    case 'task.assignee.added': return [`Assigned ${userName(event.after)}`];
    case 'task.assignee.removed': return [`Unassigned ${userName(event.before)}`];
    case 'task.updated': return [fieldText(event, roadmap)];
    case 'task.deleted': return ['Deleted the task'];
    case 'task.restored': return ['Restored the task'];
    case 'comment.edited': return ['Edited a comment'];
    case 'comment.deleted': return ['Removed a comment'];
    case 'comment.restored': return ['Restored a comment'];
    case 'attachment.created': return [`Attached ${file}`];
    case 'attachment.deleted': return [`Removed ${file}`];
    case 'attachment.restored': return [`Restored ${file}`];
    case 'attachment.retention.updated': return [`Made ${file} ${event.after ? 'temporary' : 'permanent'}`];
    // The storage cleanup removed a temporary file.
    case 'attachment.cleaned': return [`Cleaned up ${file}`];
    default: return [String(event.eventType ?? 'Changed').replaceAll(/[._]/g, ' ')];
  }
}

/**
 * A task's activity as its page shows it, from the server's answer.
 * @param {any[]} visits @param {any[]} [users] @param {{tracks?:any[],epics?:any[]}} [roadmap] the projection's tracks and epics, which name a task's place
 * @returns {ActivityVisit[]}
 */
export function mapTaskActivity(visits, users = [], roadmap = {}) {
  const userName = (id) => users.find((user) => user.id === id)?.name ?? id ?? 'a former member';
  const entry = ({ event, card, change, minutes, silentAt, running }) => {
    const item = event ?? card ?? change, [text, note] = event ? [event.name, event.note] : changeText(item, userName, roadmap);
    return {
      id: item.id, kind: event ? 'event' : card ? 'card' : 'change', text: plain(text), note: plain(note), failed: !!event?.failed,
      at: secondsToMilliseconds(event ? event.at : item.createdAt), loggedAt: secondsToMilliseconds(event?.loggedAt) ?? null,
      who: event?.authorId ?? item.actorUserId ?? null, name: event?.authorName ?? item.actorName ?? null, app: event?.appName ?? item.actorAppName ?? null,
      revision: event?.revision ?? null, blockId: item.metadata?.blockId ?? null, block: BLOCKS[item.eventType] ?? null,
      minutes: { work: 0, waiting: 0, noActivity: 0, queued: 0, ...minutes }, silentAt: secondsToMilliseconds(silentAt) ?? null, running: running ?? null,
    };
  };
  return visits.map(({ place, entries }) => ({ place, entries: entries.map(entry) }));
}

/** An event of an epic as its drawer lists it. @param {any} event */
export function mapEpicActivity(event) {
  const fields = { title: 'title', description: 'description', trackId: 'track', startDate: 'start date', endDate: 'end date', state: 'state' };
  const text = {
    'epic.created': 'created the epic', 'epic.restored': 'restored the epic', 'epic.completed': 'marked the epic as done', 'epic.reopened': 'reopened the epic',
    'epic.updated': `updated the ${fields[event.fieldKey] ?? event.fieldKey ?? 'epic'}`,
  }[event.eventType] ?? String(event.eventType ?? 'updated the epic').replaceAll(/[._]/g, ' ');
  return { id: event.id, who: event.actorUserId ?? 'system', actorName: event.actorName ?? null, ts: secondsToMilliseconds(event.createdAt), text };
}
