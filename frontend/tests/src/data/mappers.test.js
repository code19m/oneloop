import assert from 'node:assert/strict';
import test from 'node:test';
import {mapEpicActivity,mapTaskActivity} from '../../../src/data/activity-mapper.js';
import {mapInboxItem} from '../../../src/data/inbox-mapper.js';
import {mentionFromWire,mentionsToWire} from '../../../src/data/wire.js';

/** How the page shows `change` of a task. */
const shown = (change, users, roadmap) => { const [{entries:[{text,note}]}] = mapTaskActivity([{place:'queue',entries:[{change}]}], users, roadmap); return note ? [text,note] : [text]; };

test('a change of a task says what happened, with the text that someone wrote about it as its note', () => {
  const users = [{id:'u2',name:'Bob'}];
  for (const [change, ...expected] of [
    [{eventType:'task.created'}, 'Created'],
    [{eventType:'task.moved',before:'in_progress',after:'in_review'}, 'Moved to In Review'],
    [{eventType:'task.blocked'}, 'Blocked'],
    [{eventType:'task.blocked',after:{reason:'Waiting for approval'}}, 'Blocked', 'Waiting for approval'],
    [{eventType:'task.block.reason.updated',after:{reason:'Waiting for documents'}}, 'Edited the block reason', 'Waiting for documents'],
    [{eventType:'task.unblocked',after:{resolution:'Approved'}}, 'Unblocked', 'Approved'],
    [{eventType:'task.unblocked_and_completed',after:{resolution:'Approved'}}, 'Unblocked and completed', 'Approved'],
    [{eventType:'task.assignee.added',before:null,after:'u2'}, 'Assigned Bob'],
    [{eventType:'task.assignee.removed',before:'u2',after:null}, 'Unassigned Bob'],
    [{eventType:'task.updated',fieldKey:'title'}, 'Edited the title'],
    [{eventType:'task.updated',fieldKey:'deadline'}, 'Changed the deadline'],
    [{eventType:'attachment.created',metadata:{name:'plan.pdf'}}, 'Attached plan.pdf'],
    [{eventType:'attachment.retention.updated',after:true,metadata:{name:'plan.pdf'}}, 'Made plan.pdf temporary'],
    [{eventType:'attachment.cleaned',metadata:{name:'old.txt'}}, 'Cleaned up old.txt'],
    // Restores read like the deletions they undo.
    [{eventType:'task.restored'}, 'Restored the task'],
    [{eventType:'comment.restored'}, 'Restored a comment'],
    [{eventType:'attachment.restored',metadata:{name:'plan.pdf'}}, 'Restored plan.pdf'],
    // An older file name that turns the direction of what follows can't pose as another file.
    [{eventType:'attachment.created',metadata:{name:'Invoice\u202efdp.exe'}}, 'Attached Invoicefdp.exe'],
    // A server newer than this page may know more changes.
    [{eventType:'task.watcher_added'}, 'task watcher added'],
  ]) assert.deepEqual(shown(change, users), expected, change.eventType);
});

test('a change of a task\'s track or epic names where the task went, and a gone epic goes without its name', () => {
  const roadmap = {tracks:[{id:'ios',name:'iOS'}], epics:[{id:'pay',title:'Payments v2'},{id:'web',title:'Web launch'}]};
  for (const [fieldKey, before, after, text] of [
    ['trackId', 'web-track', 'ios', 'Moved to iOS'],
    ['trackId', 'ios', 'deleted-track', 'Moved to another track'],
    ['epicId', null, 'pay', 'Added to Payments v2'],
    ['epicId', 'pay', null, 'Removed from Payments v2'],
    ['epicId', 'deleted-epic', null, 'Removed from its epic'],
    ['epicId', 'pay', 'web', 'Moved to Web launch'],
  ]) assert.deepEqual(shown({eventType:'task.updated',fieldKey,before,after}, [], roadmap), [text], `${fieldKey} ${before} ${after}`);
});

test('an entry keeps who did it and through which app, when, how long it took and which block it was about', () => {
  const visits = [{place:'build',entries:[
    {card:{id:'c1',eventType:'task.blocked',actorUserId:'u1',actorName:'Ann',actorAppName:'Planning Assistant',createdAt:5,metadata:{blockId:'b1'}},minutes:{work:0,waiting:3,noActivity:0}},
    {event:{id:'e1',name:'Tests failed',failed:true,note:'3 of 214',at:200,loggedAt:260,authorId:'u2',authorName:'Bob',revision:2},minutes:{work:120,waiting:0,noActivity:5},silentAt:7400,running:'work'},
  ]}];
  assert.deepEqual(mapTaskActivity(visits), [{place:'build',entries:[
    {id:'c1',kind:'card',text:'Blocked',note:'',failed:false,at:5000,loggedAt:null,who:'u1',name:'Ann',app:'Planning Assistant',revision:null,blockId:'b1',minutes:{work:0,waiting:3,noActivity:0,queued:0},silentAt:null,running:null,block:'start'},
    {id:'e1',kind:'event',text:'Tests failed',note:'3 of 214',failed:true,at:200_000,loggedAt:260_000,who:'u2',name:'Bob',app:null,revision:2,blockId:null,minutes:{work:120,waiting:0,noActivity:5,queued:0},silentAt:7_400_000,running:'work',block:null},
  ]}]);
});

test('an event of an epic reads as a line about who did it', () => {
  for (const [event, text] of [
    [{eventType:'epic.created'}, 'created the epic'],
    [{eventType:'epic.updated',fieldKey:'startDate'}, 'updated the start date'],
    [{eventType:'epic.completed'}, 'marked the epic as done'],
    [{eventType:'epic.restored'}, 'restored the epic'],
  ]) assert.deepEqual(mapEpicActivity({id:'a1',actorUserId:'u1',actorName:'Ann',createdAt:5,...event}), {id:'a1',who:'u1',actorName:'Ann',ts:5000,text});
});

test('an Inbox item keeps the server IDs and names the actor only by their user ID', () => {
  const item = mapInboxItem({id:'n1',eventType:'discussion.mention',actorName:'Bob',actorUserId:'u2',projectId:'p1',taskId:'opaque-task',taskKey:'ONE-101',taskTitle:'Review',destinationAvailable:true,createdAt:12,readAt:null,archivedAt:null});
  assert.equal(item.taskId, 'opaque-task');
  assert.equal(item.taskKey, 'ONE-101');
  assert.equal(item.createdAt, 12_000);
  // Two people may share a name, so the avatar never comes from the name.
  assert.equal(mapInboxItem({id:'one',actorName:'Same name',actorUserId:'alice'}).actorId, 'alice');
  assert.equal(mapInboxItem({id:'two',actorName:'Same name',actorUserId:'bob'}).actorId, 'bob');
  assert.equal(mapInboxItem({id:'legacy',actorName:'Same name'}).actorId, null);
  assert.equal(mapInboxItem({id:'unavailable',actorName:null,actorUserId:null}).actorId, null);
});

test('block Inbox items tell direct from broadcast mentions and keep older rows readable', () => {
  for (const [eventType, reason] of [
    ['task.block.mentioned','block-mention'],['task.block.everyone','block-everyone'],
    ['task.blocked','blocked'],['task.block.reason.updated','block-mention'],
  ]) assert.equal(mapInboxItem({id:'block-item',eventType,blockId:'episode',destinationAvailable:true}).reason, reason, eventType);
});

test('mentions cross the wire as UTF-16 offsets, with the at sign only in the wire label', () => {
  const text = 'Hi 👋 @bob';
  const wire = [{kind:'user',userId:'u2',startOffset:6,endOffset:10,label:'@bob'}];
  assert.deepEqual(mentionsToWire(text, [{id:'u2',label:'bob',start:6,end:10}]), wire);
  assert.deepEqual(wire.map(mentionFromWire), [{id:'u2',label:'bob',start:6,end:10}]);
  assert.deepEqual(mentionsToWire('@everyone', [{id:'everyone',start:0,end:9}]), [{kind:'everyone',startOffset:0,endOffset:9,label:'@everyone'}]);
  assert.deepEqual(mentionFromWire({kind:'everyone',label:'@everyone',startOffset:0,endOffset:9}), {id:'everyone',label:'everyone',start:0,end:9});
});
