import assert from 'node:assert/strict';
import test, {mock} from 'node:test';
import {ApiError} from '../../../../src/data/api-client.js';
import {createRequire} from 'node:module';
import {installCollaborationController} from '../../../../src/features/collaboration/controller.js';
import {settle} from '../../../support/helpers.cjs';

// The controller coalesces live reads with 60 ms timers. Tests that observe
// that coalescing drive a mocked clock and let promise chains settle between
// steps instead of sleeping.
let mockedClock=false;
function useMockedClock(){mock.timers.enable({apis:['setTimeout']});mockedClock=true;}
test.afterEach(()=>{if(mockedClock)mock.timers.reset();mockedClock=false;});
async function delay(milliseconds){for(let elapsed=0;elapsed<milliseconds;elapsed+=10){mock.timers.tick(10);await settle();}}
const tick=()=>mockedClock?delay(1):new Promise((resolve)=>setTimeout(resolve,0));

const {JSDOM,importModule}=createRequire(import.meta.url)('../../../support/dom.cjs');

/** The real Recovery, on a jsdom page, for a fixture's data, transport and app. */
function pageRecovery({data,transport,app},options={}){
  const dom=new JSDOM('<!doctype html><body></body>',{url:'http://localhost/',runScripts:'outside-only',pretendToBeVisual:true});
  const views={...app,refresh(){},composerDraft:()=>null,restoreComposerDraft(){},noteTaskSaving(){},clearTaskSaving(){}};
  return importModule(dom,'src/features/recovery/controller.js').createRecoveryController({data,api:transport.api,gateway:{invalidate(){},hasPending:()=>false},getApp:()=>views,getAuth:()=>null,reload:transport.reload,online:()=>true,...options});
}

function fixture(overrides={}){
  const data={
    session:{id:'s1',userId:'u1'},
    users:[{id:'u1',username:'taylorwu',name:'Nico'},{id:'u2',username:'bob',name:'Bob'}],
    projects:[{id:'p1',name:'Project'}],notifications:[],
    tasks:[{id:'ONE-101',internalId:'opaque-task',projectId:'p1',comments:[],activity:[]}],
    ...overrides.data,
  };
  const commandCalls=[],apiCalls=[],listeners=new Set(),published=[];
  const api={
    comments:async(taskId,options)=>{apiCalls.push(['comments',taskId,options]);return {items:[],nextCursor:null};},
    taskActivity:async(taskId,options)=>{apiCalls.push(['activity',taskId,options]);return {visits:[]};},
    inbox:async(options)=>{apiCalls.push(['inbox',options]);return {items:[],nextCursor:null,unreadCount:0,filteredCount:0};},
    ...overrides.api,
  };
  const transport={api,data,commands:{execute:async(...args)=>{commandCalls.push(args);return {entities:[],events:[],replayed:false};}},reload:async()=>({stale:false}),publish(change){published.push(change);},subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);},...overrides.transport};
  const app={context:()=>({view:'task',taskId:'ONE-101',projectId:'p1'}),toast(){},openTask(){},...overrides.app};
  const pages=[],saved=[],inboxes=[];
  const facade={filter:()=>({projects:[],unread:false,archived:false}),taskPage:(...args)=>pages.push(args),commentSaved:(...args)=>saved.push(args),commentDeleted(){},eventRemoved(){},eventRestored(){},inboxPage:(value)=>inboxes.push(value),feedback(){},showTarget(){},unreadCount(){},...overrides.facade};
  const events={listeners:{},addEventListener(name,fn){this.listeners[name]=fn;},close(){this.closed=true;}};
  // Recovery that hears of nothing, unless the test gives its own, or a function of the page that makes it.
  const quiet={handleRouteError(){},isRevisionConflict:()=>false,liveConnected(){},ownsAnswer:()=>true,livePaused(){},liveDisconnected(){},sessionExpired:()=>false};
  const recovery=typeof overrides.recovery==='function'?overrides.recovery({data,transport,app}):{...quiet,...overrides.recovery};
  const controller=installCollaborationController({transport,recovery,eventSourceFactory:overrides.eventSourceFactory??(()=>events),visibility:overrides.visibility});
  controller.bind(app,facade);
  return {controller,recovery,data,transport,app,facade,events,pages,saved,inboxes,commandCalls,apiCalls,listeners,published};
}

for(const kind of ['reconcile','activity.changed'])test(`live ${kind} refreshes the project list without a selected project`,async()=>{
  useMockedClock();
  const reloads=[];
  const t=fixture({data:{projects:[]},app:{context:()=>({view:'no-projects',projectId:null})},transport:{reload:async options=>{reloads.push(options);return {stale:false};}}});
  try{
    const hint=kind==='reconcile'?{}:{projectId:'first-project',entityType:'membership',entityId:'new-member',entityRevision:1};
    for(let i=0;i<3;i++)t.events.listeners[kind==='reconcile'?'reconcile':'hint']({data:JSON.stringify({kind,...hint})});
    await delay(90);
    assert.equal(reloads.length,1);assert.equal(reloads[0].background,true);assert.equal(reloads[0].viewOnly,false);
  }finally{t.controller.dispose();}
});

test('task reconciliation uses opaque IDs, server activity and scoped refresh metadata',async()=>{
  const t=fixture({api:{
    comments:async(taskId)=>({items:[{id:'c1',projectId:'p1',taskId,authorId:'u2',authorName:'Bob',rootId:'c1',replyToId:null,content:'Hi 👋 @bob',mentions:[{kind:'user',userId:'u2',startOffset:6,endOffset:10,label:'@bob'}],createdAt:20,editedAt:22,deletedAt:null,revision:1}],nextCursor:'comments-next'}),
    taskActivity:async()=>({visits:[{place:'queue',entries:[
      {card:{id:'a1',eventType:'task.created',createdAt:19}},
      {change:{id:'a2',eventType:'comment.edited',actorUserId:'u2',actorName:'Bob',createdAt:21,metadata:{}}},
    ]}]}),
  }});
  t.controller.beforeRender({userId:'u1',view:'task',projectId:'p1',taskId:'ONE-101'});
  t.controller.mount({view:'task',taskId:'ONE-101'});await tick();
  const [comment]=t.data.tasks[0].comments;
  assert.equal(comment.id,'c1');assert.equal(comment.ts,20_000);assert.equal(comment.editedAt,22_000);
  assert.deepEqual(comment.mentions,[{id:'u2',label:'bob',start:6,end:10}]);
  assert.deepEqual(t.data.tasks[0].activity.map(({place,entries})=>[place,entries.map((entry)=>entry.text)]),[['queue',['Created','Edited a comment']]]);
  assert.deepEqual(t.pages,[['ONE-101',{loaded:false,loading:true,error:false,commentsFrom:null,background:false}],['ONE-101',{loaded:true,loading:false,error:false,commentsFrom:{ts:20_000,id:'c1'},background:false}]]);
});

test('same-second comments keep the order of their server IDs through initial, appended and reconciled pages',async()=>{
  useMockedClock();
  let phase=0;
  const comment=(id)=>({id,projectId:'p1',taskId:'opaque-task',authorId:'u2',authorName:'Bob',rootId:id,replyToId:null,content:id,mentions:[],createdAt:20,editedAt:null,deletedAt:null,revision:1});
  const t=fixture({api:{task:async()=>({id:'opaque-task',projectId:'p1',trackId:'tr1',epicId:'e1',taskKey:'ONE-101',title:'Reconciled',description:'',status:'planning',position:1,deadline:null,createdAt:20,updatedAt:20,revision:1,assigneeIds:[],activeBlock:null})}});
  const page=(items,nextCursor)=>({items,nextCursor});
  t.transport.api.comments=async(_taskId,options)=>page(phase===0?[comment('c2'),comment('c1')]:phase===1?[comment('c3')]:[comment('c4'),comment('c0')],phase===2?null:'more-comments');
  t.controller.beforeRender({userId:'u1',view:'task',projectId:'p1',taskId:'ONE-101'});
  t.controller.mount({view:'task',taskId:'ONE-101'});await tick();
  assert.deepEqual(t.data.tasks[0].comments.map((item)=>item.id),['c1','c2']);
  phase=1;await t.controller.moreComments('ONE-101');
  assert.deepEqual(t.data.tasks[0].comments.map((item)=>item.id),['c1','c2','c3']);
  phase=2;t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed'})});await delay(90);
  assert.deepEqual(t.data.tasks[0].comments.map((item)=>item.id),['c0','c4']);
});

test('comment commands preserve canonical server content and do not publish local audit entries',async()=>{
  const t=fixture();
  t.transport.commands.execute=async(...args)=>{t.commandCalls.push(args);return {entities:[{id:'c2',projectId:'p1',taskId:'opaque-task',authorId:'u1',authorName:'Nico',rootId:'c2',replyToId:null,content:'Saved',mentions:[],createdAt:30,editedAt:null,deletedAt:null,revision:1}],events:[{id:'a2'}],replayed:false};};
  const task=t.data.tasks[0];
  assert.equal(await t.controller.saveComment({task,mode:'comment',targetId:null,commentId:null,revision:null,text:'Saved @bob',mentions:[{id:'u2',label:'bob',start:6,end:10}],interactionId:'logical-1'}),true);
  assert.equal(t.commandCalls[0][0],'discussion.comment.create');
  assert.deepEqual(t.commandCalls[0][1],{taskId:'opaque-task',content:'Saved @bob',replyToId:null,mentions:[{kind:'user',userId:'u2',startOffset:6,endOffset:10,label:'@bob'}]});
  assert.equal(task.comments[0].text,'Saved');assert.equal(task.activity.length,0);
  assert.equal(t.saved.length,1);assert.equal(t.saved[0][1].id,'c2');
});

test('double comment submission shares the complete interaction and publishes success once',async()=>{
  const t=fixture();let release;const pending=new Promise((resolve)=>{release=resolve;});
  t.transport.commands.execute=async(...args)=>{t.commandCalls.push(args);await pending;return {entities:[{id:'c2',projectId:'p1',taskId:'opaque-task',authorId:'u1',authorName:'Nico',rootId:'c2',replyToId:null,content:'Saved',mentions:[],createdAt:30,editedAt:null,deletedAt:null,revision:1}],events:[{id:'a2'}]};};
  const input={task:t.data.tasks[0],mode:'comment',targetId:null,commentId:null,revision:null,text:'Saved',mentions:[],interactionId:'logical-1'};
  const first=t.controller.saveComment(input),second=t.controller.saveComment(input);assert.strictEqual(first,second);release();await Promise.all([first,second]);
  assert.equal(t.commandCalls.length,1);assert.equal(t.saved.length,1);
});

test('failed comment writes keep server data unchanged and report inline plus global feedback',async()=>{
  const toasts=[],feedback=[];const t=fixture({app:{toast:(...args)=>toasts.push(args)},facade:{feedback:(message)=>feedback.push(message)}});
  t.transport.commands.execute=async()=>{throw Object.assign(new Error('Still offline'),{code:'network_error',uncertain:true});};
  const ok=await t.controller.saveComment({task:t.data.tasks[0],mode:'comment',text:'Keep this text',mentions:[],interactionId:'failed-1'});
  assert.equal(ok,false);assert.equal(t.data.tasks[0].comments.length,0);assert.deepEqual(feedback,['Connection lost. Check your connection and try again.']);assert.deepEqual(toasts,[['Connection lost. Check your connection and try again.','error']]);
});

test('comment saves let the gateway compare changed intent instead of blindly retrying old content',async()=>{
  let retries=0,executes=0;
  const commands={
    hasUncertain:()=>true,
    retry:async()=>{retries++;throw new Error('stale content was retried');},
    execute:async(_operation,payload)=>{executes++;return {entities:[{id:'c2',projectId:'p1',taskId:'opaque-task',authorId:'u1',authorName:'Nico',rootId:'c2',replyToId:null,content:payload.content,mentions:[],createdAt:30,editedAt:null,deletedAt:null,revision:1}],events:[]};},
  };
  const t=fixture({transport:{commands}}),task=t.data.tasks[0];
  assert.equal(await t.controller.saveComment({task,mode:'comment',text:'New intent',mentions:[],interactionId:'same-editor'}),true);
  assert.equal(executes,1);assert.equal(retries,0);assert.equal(task.comments[0].text,'New intent');
});

test('an edited-comment conflict reviews the canonical value before an explicit latest-revision retry',async()=>{
  let commandCalls=0,reviewed='';
  const t=fixture({facade:{commentEditor:()=>({})},recovery:{
    isRevisionConflict:()=>true,
    async resolveConflict(input){await input.reloadLatest();const latest=input.latestEntity();reviewed=input.target.latestValue(latest);return {saved:true,result:await input.retry(latest.revision)};},
  },api:{
    comments:async()=>({items:[{id:'c1',projectId:'p1',taskId:'opaque-task',authorId:'u1',authorName:'Nico',rootId:'c1',replyToId:null,content:'Latest saved',mentions:[],createdAt:20,editedAt:21,deletedAt:null,revision:3}],nextCursor:null}),
  }});
  t.data.tasks[0].comments=[{id:'c1',who:'u1',text:'Old',revision:1,ts:20_000}];
  t.transport.commands.execute=async(_operation,_payload,options)=>{
    commandCalls++;
    if(options.expectedRevision===1)throw Object.assign(new Error('record changed; latest revision is 3'),{status:409,code:'revision_conflict'});
    assert.equal(options.expectedRevision,3);
    return {entities:[{id:'c1',projectId:'p1',taskId:'opaque-task',authorId:'u1',authorName:'Nico',rootId:'c1',replyToId:null,content:'Keep mine',mentions:[],createdAt:20,editedAt:22,deletedAt:null,revision:4}],events:[{id:'a4'}]};
  };
  const ok=await t.controller.saveComment({task:t.data.tasks[0],mode:'edit',commentId:'c1',revision:1,text:'Keep mine',mentions:[],interactionId:'edit-conflict'});
  assert.equal(ok,true);assert.equal(reviewed,'Latest saved');assert.equal(commandCalls,2);assert.equal(t.data.tasks[0].comments[0].text,'Keep mine');
});

test('Inbox reads use server filters, counts and cursor pagination; bulk changes keep the same filter',async()=>{
  let page=0;const t=fixture({api:{inbox:async(options)=>{
    page++;return {items:[{id:`n${page}`,eventType:'task.assigned',actorName:'Bob',actorUserId:'u2',projectId:'p1',projectName:'Project',taskId:'opaque-task',taskKey:'ONE-101',taskTitle:'Review',destinationAvailable:true,createdAt:40-page,readAt:null,archivedAt:null}],nextCursor:page===1?'next':null,unreadCount:7,filteredCount:12};
  }}});
  const filter={projects:['p1'],unread:true,archived:false};t.facade.filter=()=>filter;
  await t.controller.loadInbox(filter);assert.equal(t.data.notifications.length,1);assert.equal(t.inboxes.at(-1).unreadCount,7);assert.equal(t.inboxes.at(-1).filteredCount,12);
  await t.controller.moreInbox(filter);assert.equal(t.data.notifications.length,2);
  assert.equal(await t.controller.bulk('read',filter),true);
  assert.equal(t.commandCalls.at(-1)[0],'inbox.bulkMarkRead');assert.deepEqual(t.commandCalls.at(-1)[1].filter,{projectIds:['p1'],unreadOnly:true,archived:false});
});

test('first read failure ends loading, Retry succeeds, and background failures keep loaded data',async()=>{
  let inboxFails=true,taskFails=true,taskAttempts=0;
  const notice={id:'n1',eventType:'task.assigned',actorName:'Bob',actorUserId:'u2',projectId:'p1',taskId:'opaque-task',taskKey:'ONE-101',taskTitle:'Review',destinationAvailable:true,createdAt:40};
  const comment={id:'c1',authorId:'u2',authorName:'Bob',rootId:'c1',content:'Saved reply',mentions:[],createdAt:20,revision:1};
  const t=fixture({api:{
    inbox:async()=>{if(inboxFails)throw new Error('Unavailable');return {items:[notice],nextCursor:null,unreadCount:1,filteredCount:1};},
    comments:async()=>{taskAttempts++;if(taskFails)throw new Error('Unavailable');return {items:[comment],nextCursor:null};},
  }});
  const filter={projects:[],unread:false,archived:false};
  await t.controller.loadInbox(filter);
  assert.equal(t.inboxes.at(-1).loading,false);assert.equal(t.inboxes.at(-1).loaded,false);assert.equal(t.inboxes.at(-1).error,true);
  assert.equal(t.data.notifications.length,0);
  inboxFails=false;await t.controller.loadInbox(filter);
  assert.equal(t.inboxes.at(-1).loaded,true);assert.equal(t.inboxes.at(-1).error,false);assert.equal(t.data.notifications[0].id,'n1');
  inboxFails=true;await t.controller.loadInbox(filter);
  assert.equal(t.inboxes.at(-1).loaded,true);assert.equal(t.inboxes.at(-1).error,true);assert.equal(t.data.notifications[0].id,'n1');
  await t.controller.loadTaskPage('ONE-101');
  assert.equal(t.pages.at(-1)[1].loaded,false);assert.equal(t.pages.at(-1)[1].loading,false);assert.equal(t.pages.at(-1)[1].error,true);
  t.controller.mount({view:'task',taskId:'ONE-101'});assert.equal(taskAttempts,1);
  taskFails=false;await t.controller.loadTaskPage('ONE-101');
  assert.equal(t.pages.at(-1)[1].loaded,true);assert.equal(t.data.tasks[0].comments[0].text,'Saved reply');
  taskFails=true;await t.controller.loadTaskPage('ONE-101');
  assert.equal(t.pages.at(-1)[1].loaded,true);assert.equal(t.pages.at(-1)[1].error,true);assert.equal(t.data.tasks[0].comments[0].text,'Saved reply');
});

test('SSE reconciliation passively refreshes canonical task fields before scoped discussion data',async()=>{
  useMockedClock();
  let request;
  const canonical={id:'opaque-task',projectId:'p1',trackId:'tr1',epicId:'e1',taskKey:'ONE-101',title:'Changed elsewhere',description:'',status:'in_progress',position:1,deadline:null,createdAt:1,updatedAt:2,revision:2,assigneeIds:[],activeBlock:null};
  let refreshed=0,t;
  // The page draws again with the new task object, as the views do.
  t=fixture({api:{task:async(id,options)=>{request={id,options};return canonical;}},facade:{canonicalTask:()=>{refreshed++;t.controller.mount({view:'task',taskId:'ONE-101'});}}});
  t.controller.beforeRender({userId:'u1',view:'task',projectId:'p1',taskId:'ONE-101'});
  t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed'})});await delay(90);
  assert.deepEqual(t.published,[{type:'sse',kind:'activity.changed',taskId:'ONE-101'}]);
  assert.equal(request.id,'opaque-task');assert.equal(request.options.background,true);
  assert.equal(t.data.tasks[0].title,'Changed elsewhere');assert.equal(refreshed,1);
  assert.deepEqual(t.apiCalls.map(([name,_id,options])=>[name,options.background]),[['comments',true],['activity',true]],'the redraw and the live read share one read');
});

test('SSE board hints coalesce, treat null revisions as unknown and wait for optimistic motion',async()=>{
  useMockedClock();
  const context={view:'board',projectId:'p1'},reloads=[];
  const t=fixture({
    app:{context:()=>context},
    transport:{reload:async(options)=>{reloads.push(options);return {stale:false};}},
  });
  t.data.tasks[0].revision=2;
  t.controller.beforeRender({userId:'u1',...context});

  t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed',projectId:'p1',entityType:'task',entityId:'opaque-task',entityRevision:null})});
  t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed',projectId:'p1',entityType:'task',entityId:'opaque-task',entityRevision:null})});
  await delay(90);
  assert.equal(reloads.length,1);assert.equal(reloads[0].viewOnly,true);

  t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed',projectId:'p1',entityType:'task',entityId:'opaque-task',entityRevision:2})});
  await delay(90);assert.equal(reloads.length,1);

  context.movePending=true;
  t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed',projectId:'p1',entityType:'task',entityId:'opaque-task',entityRevision:3})});
  await delay(90);assert.equal(reloads.length,1);
  t.data.tasks[0].revision=3;context.movePending=false;
  await delay(90);assert.equal(reloads.length,1);
  t.controller.dispose();
});

test('a hint that a column was re-spaced reloads the Board, also in the tab that made the move',async()=>{
  useMockedClock();
  const context={view:'board',projectId:'p1'},reloads=[];
  const t=fixture({app:{context:()=>context},transport:{reload:async(options)=>{reloads.push(options);return {stale:false};}}});
  // This tab moved the task twice: its command results gave it both revisions.
  t.data.tasks[0].revision=3;
  t.controller.beforeRender({userId:'u1',...context});
  const hint=(entityRevision,respaced)=>t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed',projectId:'p1',entityType:'task',entityId:'opaque-task',entityRevision,respaced})});
  hint(2,true);hint(3,false);
  await delay(90);
  assert.equal(reloads.length,1);
  assert.deepEqual(reloads[0].hints.map(item=>[item.entityRevision,item.respaced]),[[2,true]]);
  t.controller.dispose();
});

test('SSE reconciliation reloads metadata on task routes and ignores unrelated task hints',async()=>{
  useMockedClock();
  const context={view:'task',taskId:'ONE-101',projectId:'p1'},reloads=[];
  const t=fixture({
    app:{context:()=>context},
    transport:{reload:async(options)=>{reloads.push(options);return {stale:false};}},
  });
  t.controller.beforeRender({userId:'u1',...context});
  t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed',projectId:'p1',entityType:'task',entityId:'other-task',taskId:'other-task',entityRevision:2})});
  await tick();assert.equal(reloads.length,0);assert.equal(t.apiCalls.length,0);

  t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed',projectId:'p1',entityType:'epic',entityId:'e1',entityRevision:2})});
  await delay(90);
  assert.equal(reloads.length,1);assert.equal(reloads[0].background,true);
  assert.ok(t.apiCalls.some(([name])=>name==='comments'));

  t.events.listeners.reconcile({data:JSON.stringify({kind:'reconcile'})});
  await delay(90);
  assert.equal(reloads.length,2);
  t.controller.dispose();
});

test('a session change cancels queued projection reconciliation',async()=>{
  useMockedClock();
  const context={view:'board',projectId:'p1'},reloads=[];
  const t=fixture({app:{context:()=>context},transport:{reload:async(options)=>{reloads.push(options);return {stale:false};}}});
  t.controller.beforeRender({userId:'u1',...context});
  t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed',projectId:'p1',entityType:'task',entityId:'opaque-task',entityRevision:2})});
  t.data.session={id:'s2',userId:'u2'};for(const listener of t.listeners)listener({type:'auth'});
  await delay(90);assert.deepEqual(reloads,[]);
  t.controller.dispose();
});

test('SSE lifecycle reports live-channel recovery without treating a healthy API as offline',async()=>{
  const lifecycle=[];let expired=0;
  const t=fixture({recovery:{liveConnected:()=>lifecycle.push('connected'),liveDisconnected:()=>lifecycle.push('disconnected'),sessionExpired:()=>{expired++;return true;}},api:{me:async()=>{throw Object.assign(new Error('Ended'),{status:401});}}});
  t.events.listeners.open({});
  t.events.listeners.error({});await tick();
  assert.deepEqual(lifecycle,['connected','disconnected']);assert.equal(expired,1);
});

test('task access loss delegates to the shell state without a stale project toast',async()=>{
  useMockedClock();
  const states=[],toasts=[];
  const t=fixture({recovery:{handleRouteError:(error,options)=>states.push([error.status,options.background])},api:{task:async()=>{throw Object.assign(new Error('project was not found'),{status:404,code:'not_found'});}},app:{toast:(...args)=>toasts.push(args)}});
  t.controller.beforeRender({userId:'u1',view:'task',projectId:'p1',taskId:'ONE-101'});
  t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed'})});await delay(90);
  assert.deepEqual(states,[[404,true]]);assert.deepEqual(toasts,[]);
});

test('a reply comes with the comment it answers, and once every comment is read, none older is asked for',async()=>{
  const root={id:'root',rootId:'root',authorId:'u1',createdAt:1,content:null,deletedAt:2,revision:2};
  const reply={id:'reply',rootId:'root',replyToId:'root',authorId:'u2',createdAt:100,content:'Recent reply',revision:1};
  let commentsCalls=0;
  const t=fixture({api:{comments:async()=>{commentsCalls++;return {items:[reply],context:[root],nextCursor:null};}}});
  t.controller.beforeRender({userId:'u1',view:'task',projectId:'p1',taskId:'ONE-101'});
  t.controller.mount({view:'task',taskId:'ONE-101'});await tick();
  await t.controller.moreComments('ONE-101');
  assert.equal(commentsCalls,1);
  assert.deepEqual(t.data.tasks[0].comments.map(item=>[item.id,item.parentId]),[['root',null],['reply','root']]);
  assert.equal(t.data.tasks[0].comments[0].deleted,true);
  assert.equal(t.pages.at(-1)[1].commentsFrom,null);
  t.controller.dispose();
});

test('failed discussion loading after navigation cannot replace the current page',async()=>{
  const errors=[],toasts=[];let rejectComments;
  const t=fixture({recovery:{handleRouteError:error=>errors.push(error)},api:{comments:()=>new Promise((_resolve,reject)=>{rejectComments=reject;})},app:{toast:message=>toasts.push(message)}});
  try{
    t.controller.beforeRender({userId:'u1',view:'task',projectId:'p1',taskId:'ONE-101'});
    const pending=t.controller.loadTaskPage('ONE-101');
    t.controller.beforeRender({userId:'u1',view:'profile',projectId:'p1'});
    rejectComments(Object.assign(new Error('No longer visible'),{status:403}));
    assert.deepEqual(await pending,{stale:true});assert.deepEqual(errors,[]);assert.deepEqual(toasts,[]);
    assert.equal(t.pages.length,1);assert.equal(t.pages[0][1].loading,true);
  }finally{t.controller.dispose();}
});

test('task and Inbox hint bursts share reads and retain one follow-up during a slow read',async()=>{
  useMockedClock();
  let release,commentReads=0,inboxReads=0;
  const gate=new Promise(resolve=>{release=resolve;});
  const t=fixture({api:{comments:async()=>{commentReads++;if(commentReads===1)await gate;return {items:[],nextCursor:null};},inbox:async()=>{inboxReads++;return {items:[],nextCursor:null,unreadCount:0};}}});
  t.controller.beforeRender({userId:'u1',view:'task',projectId:'p1',taskId:'ONE-101'});
  const taskHint=()=>t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed',projectId:'p1',taskId:'opaque-task',entityType:'comment'})});
  const inboxHint=()=>t.events.listeners.hint({data:JSON.stringify({kind:'inbox.changed'})});
  for(let i=0;i<20;i++){taskHint();inboxHint();}
  await delay(90);assert.equal(commentReads,1);assert.equal(inboxReads,1);
  for(let i=0;i<20;i++)taskHint();
  await delay(90);assert.equal(commentReads,1);
  release();await delay(90);assert.equal(commentReads,2);
  assert.equal(t.apiCalls.filter(([kind])=>kind==='activity').length,2);
  t.controller.dispose();
});

test('a replacement task projection reloads discussion passively rather than trusting an old loaded marker',async()=>{
  const t=fixture();t.controller.mount({view:'task',taskId:'ONE-101'});await tick();assert.equal(t.apiCalls.length,2);
  t.data.tasks[0]={...t.data.tasks[0],comments:[],activity:[]};t.controller.mount({view:'task',taskId:'ONE-101'});await tick();assert.equal(t.apiCalls.length,4);
  assert.deepEqual(t.apiCalls.map(([,,options])=>options.background),[false,false,true,true],'only opening the page counts as use');
  t.controller.dispose();
});


test('hidden tabs release SSE slots and resume without a stale bootstrap cursor',async()=>{
  useMockedClock();
  const visibility=new EventTarget();visibility.visibilityState='hidden';
  const streams=[];
  const t=fixture({visibility,eventSourceFactory:url=>{
    const stream={url,listeners:{},addEventListener(name,fn){this.listeners[name]=fn;},close(){this.closed=true;}};
    streams.push(stream);return stream;
  }});
  try{
    t.data.syncCursor='old-snapshot';
    assert.equal(streams.length,0);
    visibility.visibilityState='visible';visibility.dispatchEvent(new Event('visibilitychange'));
    assert.equal(streams.length,1);assert.equal(streams[0].url,'/api/events');
    visibility.visibilityState='hidden';visibility.dispatchEvent(new Event('visibilitychange'));
    assert.equal(streams[0].closed,true);
    streams[0].listeners.hint({data:'{"kind":"inbox.changed"}'});
    assert.equal(t.published.length,0);
    visibility.visibilityState='visible';visibility.dispatchEvent(new Event('visibilitychange'));
    assert.equal(streams.length,2);
    streams[1].listeners.reconcile({data:'{"kind":"reconcile"}'});await delay(90);
    assert.ok(t.apiCalls.some(([kind])=>kind==='inbox'));
    t.data.session=null;for(const fn of t.listeners)fn({type:'bootstrap'});
    assert.equal(streams[1].closed,true);
    visibility.dispatchEvent(new Event('visibilitychange'));assert.equal(streams.length,2);
  }finally{t.controller.dispose();}
  visibility.dispatchEvent(new Event('visibilitychange'));assert.equal(streams.length,2);
});

test('a tab whose stream a newer tab took reconnects only when it is used or shown again',()=>{
  const visibility=new EventTarget();visibility.visibilityState='visible';
  const streams=[];
  const t=fixture({visibility,eventSourceFactory:url=>{
    const stream={url,listeners:{},addEventListener(name,fn){this.listeners[name]=fn;},close(){this.closed=true;}};
    streams.push(stream);return stream;
  }});
  try{
    assert.equal(streams.length,1);
    streams[0].listeners.replaced({data:'{"kind":"replaced"}'});
    assert.equal(streams[0].closed,true);
    assert.equal(streams.length,1,'no reconnect on its own');
    visibility.dispatchEvent(new Event('pointerdown'));
    assert.equal(streams.length,2);
    visibility.dispatchEvent(new Event('keydown'));
    assert.equal(streams.length,2,'one reconnect for one use');
    streams[1].listeners.replaced({data:'{"kind":"replaced"}'});
    visibility.visibilityState='hidden';visibility.dispatchEvent(new Event('visibilitychange'));
    visibility.visibilityState='visible';visibility.dispatchEvent(new Event('visibilitychange'));
    assert.equal(streams.length,3);
    visibility.dispatchEvent(new Event('pointerdown'));
    assert.equal(streams.length,3,'a shown tab is connected already');
  }finally{t.controller.dispose();}
});

test('hints of what only its own page shows skip the other views but refresh the visible Inbox across project context',async()=>{
  useMockedClock();
  for(const view of ['board','roadmap','profile','users','settings','storage','inbox']){
    const reloads=[];let inboxReads=0;
    const t=fixture({app:{context:()=>({view,projectId:'other'})},transport:{reload:async scope=>{reloads.push(scope);return {}; }},api:{inbox:async()=>{inboxReads++;return {items:[],nextCursor:null};}}});
    for(const entityType of ['comment','attachment','knowledge_source','task_event'])t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed',entityType,projectId:'p1'})});
    await delay(80);assert.equal(reloads.length,0,view);assert.equal(inboxReads,view==='inbox'?1:0,view);t.controller.dispose();
  }
});

test('task hints still reconcile Board and skip account views',async()=>{
  useMockedClock();
  for(const view of ['board','profile','users','settings','storage','inbox']){
    const reloads=[];const t=fixture({app:{context:()=>({view,projectId:'p1'})},transport:{reload:async scope=>{reloads.push(scope);return {};}}});
    t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed',projectId:'p1',entityType:'task',entityId:'opaque-task',entityRevision:2})});
    await delay(80);assert.equal(reloads.length,view==='board'?1:0,view);if(view==='board')assert.equal(reloads[0].hints[0].entityId,'opaque-task');t.controller.dispose();
  }
});

test('Inbox entry and invalidations refresh all three loaded pages including old excerpts',async()=>{
  useMockedClock();
  let version=0,reads=0,view='inbox';
  const t=fixture({app:{context:()=>({view,projectId:'p1'})},api:{inbox:async options=>{reads++;const n=Number(options.cursor??0);return {items:[{id:`n${n}`,createdAt:100-n,eventType:'discussion.mention',excerpt:version?'Updated':'Secret'}],nextCursor:n<3?String(n+1):null,filteredCount:4,unreadCount:4};}}});
  t.controller.beforeRender(t.app.context());t.controller.mount(t.app.context());await tick();
  await t.controller.moreInbox(t.facade.filter());await t.controller.moreInbox(t.facade.filter());
  assert.equal(t.data.notifications.length,3);version=1;
  t.events.listeners.hint({data:JSON.stringify({kind:'inbox.changed'})});await delay(90);
  assert.equal(t.data.notifications.length,3);assert.ok(t.data.notifications.every(item=>item.excerpt==='Updated'));
  const before=reads;t.controller.mount(t.app.context());await tick();assert.equal(reads,before,'ordinary renders do not refetch');
  view='board';t.controller.beforeRender(t.app.context());view='inbox';t.controller.beforeRender(t.app.context());t.controller.mount(t.app.context());await tick();assert.equal(reads,before+3,'entry revalidates retained pages');
  await t.controller.moreInbox(t.facade.filter());assert.equal(t.data.notifications.length,4);t.controller.dispose();
});

test('three pages of comments and deep cursors survive live comments and local saves',async()=>{
  useMockedClock();
  let edited=false;const cursors=[];
  const comment=(id,ts,text=id)=>({id,rootId:id,authorId:'u1',content:text,createdAt:ts,revision:1});
  const t=fixture({api:{
    comments:async(_id,options)=>{cursors.push(options.cursor);const n=Number(options.cursor??0);return {items:[comment(`c${n}`,100-n)],nextCursor:n<3?String(n+1):null};},
    comment:async()=>({items:[comment('c2',98,edited?'Updated':'Original')]}),
  }});
  t.controller.beforeRender(t.app.context());await t.controller.loadTaskPage('ONE-101');
  await Promise.all([t.controller.moreComments('ONE-101'),t.controller.moreComments('ONE-101')]);assert.deepEqual(cursors.slice(1),['1'],'a second press shares the first');
  await t.controller.moreComments('ONE-101');
  edited=true;t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed',projectId:'p1',taskId:'opaque-task',entityType:'comment',entityId:'c2'})});await delay(90);
  assert.deepEqual(t.data.tasks[0].comments.map(item=>item.id),['c2','c1','c0']);assert.equal(t.data.tasks[0].comments[0].text,'Updated');
  await t.controller.moreComments('ONE-101');assert.equal(cursors.at(-1),'3');assert.equal(t.data.tasks[0].comments.length,4);t.controller.dispose();
});

test('own Inbox action and its immediate hint share a refresh',async()=>{
  const t=fixture({app:{context:()=>({view:'inbox',projectId:'p1'})}});
  t.transport.commands.execute=async()=>{t.events.listeners.hint({data:JSON.stringify({kind:'inbox.changed'})});return {};};
  await t.controller.setRead('notice',false);
  assert.equal(t.apiCalls.filter(([kind])=>kind==='inbox').length,1);t.controller.dispose();
});

test('a reconnect refresh reads as many pages of comments as the page shows and scrubs older rows',async()=>{
  useMockedClock();
  let version=0;const requests=[];
  const t=fixture({api:{comments:async(_id,options)=>{const n=Number(options.cursor??0);requests.push(n);return {items:[{id:`c${n}`,rootId:`c${n}`,authorId:'u1',createdAt:100-n,content:version?'Reconciled':'Old'}],nextCursor:n<4?String(n+1):null};}}});
  t.controller.beforeRender(t.app.context());await t.controller.loadTaskPage('ONE-101');await t.controller.moreComments('ONE-101');await t.controller.moreComments('ONE-101');
  version=1;requests.length=0;t.events.listeners.reconcile({data:'{}',type:'reconcile'});await delay(90);
  assert.deepEqual(requests,[0,1,2]);assert.equal(t.data.tasks[0].comments.length,3);assert.ok(t.data.tasks[0].comments.every(item=>item.text==='Reconciled'));t.controller.dispose();
});

test('successive Board hints serialize while the first reconciliation is slow',async()=>{
  useMockedClock();
  let release;const gate=new Promise(resolve=>{release=resolve;}),reloads=[];
  const t=fixture({app:{context:()=>({view:'board',projectId:'p1'})},transport:{reload:async scope=>{reloads.push(scope);if(reloads.length===1)await gate;return {};}}});
  const hint=id=>t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed',projectId:'p1',entityType:'task',entityId:id,entityRevision:2})});
  hint('first');await delay(80);hint('second');await delay(80);assert.equal(reloads.length,1);
  release();await delay(80);assert.equal(reloads.length,2);assert.equal(reloads[1].hints[0].entityId,'second');t.controller.dispose();
});


test('Inbox append only publishes its fetched page and uses a busy control before reads',async()=>{
  const busy=[];
  const t=fixture({facade:{inboxBusy:value=>busy.push(value)},api:{inbox:async options=>({items:[{id:options.cursor?'older':'first',createdAt:100,eventType:'task.assigned'}],nextCursor:options.cursor?null:'next',unreadCount:2,filteredCount:2})}});
  const filter=t.facade.filter();await t.controller.loadInbox(filter);
  t.inboxes.length=0;
  await t.controller.moreInbox(filter);
  assert.deepEqual(busy,[true]);assert.equal(t.inboxes.length,1);
  assert.deepEqual(t.inboxes[0].items.map(item=>item.id),['older']);
  assert.deepEqual(t.data.notifications.map(item=>item.id),['first','older']);t.controller.dispose();
});


test('SSE open plus reconcile performs one reload after reconnect',async()=>{
  useMockedClock();
  let reloads=0;const sources=[],timers=[];
  const t=fixture({app:{context:()=>({view:'board',projectId:'p1'})},api:{me:async()=>({})},transport:{reload:async()=>{reloads++;return {stale:false};}},eventSourceFactory:url=>{const source={url,listeners:{},addEventListener(name,fn){this.listeners[name]=fn;},close(){}};sources.push(source);return source;},
    recovery:page=>pageRecovery(page,{setTimer:callback=>{timers.push(callback);return timers.length;},clearTimer(){}})});
  const recovery=t.recovery;
  try{
    sources[0].listeners.error();await tick();timers.at(-1)();
    assert.equal(sources.length,2);assert.equal(sources[1].url,'/api/events');
    sources[1].listeners.open();sources[1].listeners.reconcile({data:'{}'});
    await delay(100);assert.equal(reloads,1);assert.equal(t.apiCalls.filter(call=>call[0]==='inbox').length,1);
  }finally{t.controller.dispose();recovery.dispose();}
});

/** A page with streams that record their listeners, and the real recovery controller. */
function streamingPage(overrides={}){
  const sources=[],timers=[];let expires=0;
  const t=fixture({...overrides,eventSourceFactory:url=>{const source={url,listeners:{},addEventListener(name,fn){this.listeners[name]=fn;},close(){this.closed=true;}};sources.push(source);return source;},
    recovery:page=>pageRecovery(page,{getAuth:()=>({expire(){expires++;}}),setTimer:callback=>{timers.push(callback);return timers.length;},clearTimer(){}})});
  return {...t,sources,get expires(){return expires;},restore(){t.controller.dispose();t.recovery.dispose();}};
}

test('a hidden tab whose stream comes back for someone who signed in elsewhere ends its session and reads nothing for them',async()=>{
  useMockedClock();
  const visibility=new EventTarget();visibility.visibilityState='hidden';
  const t=streamingPage({visibility});
  try{
    visibility.visibilityState='visible';visibility.dispatchEvent(new Event('visibilitychange'));
    t.sources[0].listeners.reconcile({data:JSON.stringify({kind:'reconcile',after:'',userId:'u2'})});
    await delay(90);
    assert.equal(t.expires,1);assert.equal(t.recovery.expired,true);assert.equal(t.sources[0].closed,true);
    assert.deepEqual(t.apiCalls,[],'nothing is read for the other person');
  }finally{t.restore();}
});

test('a stream for the person the tab shows goes on, and so does one from a server that names no one',async()=>{
  useMockedClock();
  for(const named of [{userId:'u1'},{}]){
    let reloads=0;
    const t=streamingPage({app:{context:()=>({view:'board',projectId:'p1'})},transport:{reload:async()=>{reloads++;return {stale:false};}}});
    try{
      t.sources[0].listeners.reconcile({data:JSON.stringify({kind:'reconcile',after:'',...named})});
      await delay(90);
      assert.equal(t.expires,0);assert.equal(reloads,1);
    }finally{t.restore();}
  }
});

test('a lost stream that finds someone else signed in ends this tab\'s session',async()=>{
  const t=streamingPage({api:{me:async()=>({user:{id:'u2'},sessionId:'s9'})}});
  try{
    t.sources[0].listeners.error();for(let turn=0;turn<5&&!t.expires;turn++)await tick();
    assert.equal(t.expires,1);assert.equal(t.recovery.expired,true);
  }finally{t.restore();}
});

test('a new comment the server did not take tells the page, so its text comes back; a saved one does not',async()=>{
  const t=fixture(),unsent=[],input=(text)=>({task:t.data.tasks[0],mode:'reply',targetId:'root',text,mentions:[],interactionId:text,unsent:error=>unsent.push([text,error.code])});
  t.transport.commands.execute=async()=>{throw new ApiError('Unable to reach oneloop',{code:'network_error',uncertain:true});};
  assert.equal(await t.controller.saveComment(input('Lost')),false);
  t.transport.commands.execute=async(_operation,payload)=>({entities:[{id:'c1',projectId:'p1',taskId:'opaque-task',authorId:'u1',authorName:'Nico',rootId:'root',replyToId:'root',content:payload.content,mentions:[],createdAt:20,editedAt:null,deletedAt:null,revision:1}],events:[{id:'a1'}]});
  assert.equal(await t.controller.saveComment(input('Kept')),true);
  assert.deepEqual(unsent,[['Lost','network_error']]);
  assert.deepEqual(t.saved.map(([,comment,result])=>[comment.text,result.mode,result.targetId]),[['Kept','reply','root']]);
});

test('logging, removing and restoring an event each send one command, and the page hears of it once the activity is read again',async()=>{
  useMockedClock();
  const context={view:'task',taskId:'ONE-101',projectId:'p1'},heard=[],done=async change=>{await delay(70);return change;};
  const reads=()=>t.apiCalls.splice(0).map(([kind,,options])=>[kind,options.background]);
  const t=fixture({app:{context:()=>context},facade:{eventRemoved:(task,event)=>heard.push(['removed',task.id,event.revision,reads()]),eventRestored:()=>heard.push(['restored',reads()])}}),[task]=t.data.tasks;
  t.transport.commands.execute=async(...args)=>{t.commandCalls.push(args);return {entities:[{entityType:'taskEvent',id:'e1',projectId:'p1',revision:t.commandCalls.length}],events:[]};};
  const log=(input)=>t.controller.logEvent({task,interactionId:1,event:'Tests passed',starts:'',note:'',at:null,...input});
  const first=log();assert.equal(log(),first,'a second press shares the first');
  assert.equal((await done(first)).id,'e1');assert.deepEqual(reads(),[['activity',true]]);
  await done(log({interactionId:2,event:'Load test started',starts:'test',note:'k6',at:1000}));reads();
  await done(t.controller.removeEvent({task,event:{id:'e1',revision:1}}));
  // Undo also works from another page, which has nothing of the task to read.
  context.view='board';await done(t.controller.restoreEvent({task,event:{id:'e1',revision:3}}));
  assert.deepEqual(t.commandCalls,[
    ['task.event.log',{taskId:'opaque-task',event:'Tests passed',note:''},{expectedRevision:undefined,interactionKey:'task.event.log:1'}],
    ['task.event.log',{taskId:'opaque-task',event:'Load test started',note:'k6',starts:'test',at:1000},{expectedRevision:undefined,interactionKey:'task.event.log:2'}],
    ['task.event.delete',{id:'e1'},{expectedRevision:1,interactionKey:'task.event.delete:e1'}],
    ['task.event.restore',{id:'e1'},{expectedRevision:3,interactionKey:'task.event.restore:e1'}],
  ]);
  assert.deepEqual(heard,[['removed','ONE-101',3,[['activity',true]]],['restored',[]]]);
});

test('a hint of an event reads the activity again unless the page has that change or this tab removed the event',async()=>{
  useMockedClock();
  const t=fixture();t.controller.beforeRender(t.app.context());
  const read=async(entityId,entityRevision)=>{t.apiCalls.length=0;t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed',projectId:'p1',taskId:'opaque-task',entityType:'task_event',entityId,entityRevision})});await delay(90);return t.apiCalls.map(([kind])=>kind);};
  t.data.tasks[0].activity=[{place:'build',entries:[{id:'e1',revision:2}]}];
  assert.deepEqual(await read('e1',2),[],'the page shows this change');
  assert.deepEqual(await read('e1',3),['activity']);
  for(const listener of t.listeners)listener({type:'command',result:{entities:[{entityType:'taskEvent',id:'e2',deleted:true,revision:2}]}});
  assert.deepEqual(await read('e2',2),[],'this tab removed it');
  assert.deepEqual(await read('e2',3),['activity'],'and someone restored it elsewhere');
  t.controller.dispose();
});

test('after a read that failed, the next one reads the comments and the activity, whichever changed',async()=>{
  useMockedClock();
  let fails=false;const read=[],answer=kind=>async()=>{read.push(kind);if(fails)throw new Error('Unavailable');return {items:[],nextCursor:null,visits:[]};};
  const t=fixture({api:{comments:answer('comments'),taskActivity:answer('activity')}});t.controller.beforeRender(t.app.context());
  const hint=async()=>{read.length=0;t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed',projectId:'p1',taskId:'opaque-task',entityType:'task_event',entityId:'e1',entityRevision:1})});await delay(90);return read;};
  await t.controller.loadTaskPage('ONE-101');assert.deepEqual(await hint(),['activity']);
  fails=true;await t.controller.loadTaskPage('ONE-101');
  fails=false;assert.deepEqual(await hint(),['comments','activity']);assert.equal(t.pages.at(-1)[1].error,false);
  assert.deepEqual(await hint(),['activity']);
  t.controller.dispose();
});

test('an event that is logged as the session changes is logged all the same, but its page hears nothing',async()=>{
  const heard=[],t=fixture({facade:{eventRemoved:()=>heard.push('removed')}}),[task]=t.data.tasks;
  t.transport.commands.execute=async()=>{t.data.session={id:'s2',userId:'u1'};return {entities:[{entityType:'taskEvent',id:'e1',revision:1}],events:[]};};
  assert.equal((await t.controller.logEvent({task,interactionId:1,event:'Tests passed',starts:'',note:'',at:null})).id,'e1');
  t.data.session={id:'s1',userId:'u1'};await t.controller.removeEvent({task,event:{id:'e1',revision:1}});
  assert.deepEqual([heard,t.apiCalls],[[],[]]);
});

test('a change made here reads the activity once, also with its own hint',async()=>{
  useMockedClock();
  const t=fixture({api:{comment:async()=>({items:[]})}}),[task]=t.data.tasks,comment={id:'c1',revision:1};
  t.transport.commands.execute=async(operation)=>({entities:[{entityType:operation.startsWith('task.event')?'taskEvent':'comment',id:'c1',taskId:'opaque-task',authorId:'u1',rootId:'c1',content:'Edited',revision:2}],events:[{}]});
  t.controller.beforeRender(t.app.context());
  for(const [name,change,hint] of [
    ['a logged event',()=>t.controller.logEvent({task,interactionId:1,event:'Tests passed',starts:'',note:'',at:null}),{entityType:'task_event',entityId:'c1',entityRevision:2}],
    ['a removed event',()=>t.controller.removeEvent({task,event:comment}),{entityType:'task_event',entityId:'c1',entityRevision:2}],
    ['an edited comment',()=>t.controller.saveComment({task,mode:'edit',commentId:'c1',revision:1,text:'Edited',mentions:[],interactionId:'i1'}),{entityType:'comment',entityId:'c1',entityRevision:2}],
    ['a deleted comment',()=>t.controller.deleteComment({task,comment}),{entityType:'comment',entityId:'c1',entityRevision:2}],
    ['a restored comment',()=>t.controller.restoreComment({task,comment}),{entityType:'comment',entityId:'c1',entityRevision:2}],
  ]){
    for(const hinted of [false,true]){
      t.apiCalls.length=0;void change();await settle();
      if(hinted)t.events.listeners.hint({data:JSON.stringify({kind:'activity.changed',projectId:'p1',taskId:'opaque-task',...hint})});await delay(150);
      assert.equal(t.apiCalls.filter(([kind])=>kind==='activity').length,1,`${name}, ${hinted?'with':'without'} its hint`);
    }
  }
  t.controller.dispose();
});

for(const thing of ['comment','event'])test(`an Undo of a removed ${thing} that meets a busy server asks to try again; one the server refuses for good is only reported`,async()=>{
  const t=fixture(),again=[],toasts=[];t.app.toast=(...args)=>toasts.push(args);
  const undo=()=>t.controller[thing==='comment'?'restoreComment':'restoreEvent']({task:t.data.tasks[0],[thing]:{id:'removed',revision:2},again:message=>again.push(message)});
  t.transport.commands.execute=async()=>{throw new ApiError('Busy',{status:503,code:'unavailable',retryAfter:'1',uncertain:true});};
  assert(!await undo());
  assert.equal(again.length,1);assert.match(again[0],/temporarily unavailable/);assert.deepEqual(toasts,[]);
  t.transport.commands.execute=async()=>{throw new ApiError(`${thing} can no longer be restored`,{status:412,code:'precondition_failed'});};
  assert(!await undo());
  assert.equal(again.length,1);assert.equal(toasts.length,1);
});

test('temporary sessions open no event stream until password completion',()=>{
  let streams=0;
  const t=fixture({data:{session:{id:'s1',userId:'u1',temporary:true}},eventSourceFactory:()=>{streams++;return {addEventListener(){},close(){}};}});
  assert.equal(streams,0,'no initial stream for temporary session');
  t.data.session.temporary=false;for(const listener of t.listeners)listener({type:'session'});assert.equal(streams,1);
  t.controller.dispose();
});

test('a second Save of an edited comment waits for the first reply and builds on its revision',async()=>{
  const t=fixture(),pending=[];t.data.tasks[0].comments=[{id:'c1',who:'u1',text:'Old',revision:1,ts:20_000}];
  t.transport.commands.execute=(_operation,payload,options)=>new Promise(resolve=>pending.push({payload,options,resolve}));
  const reply=(index)=>pending[index].resolve({entities:[{id:'c1',projectId:'p1',taskId:'opaque-task',authorId:'u1',authorName:'Nico',rootId:'c1',replyToId:null,content:pending[index].payload.content,mentions:[],createdAt:20,editedAt:22,deletedAt:null,revision:pending[index].options.expectedRevision+1}],events:[{id:`a${index}`}]});
  const edit=(text,interactionId)=>t.controller.saveComment({task:t.data.tasks[0],mode:'edit',commentId:'c1',revision:1,text,mentions:[],interactionId});
  const first=edit('First','i1'),second=edit('Second','i2'),third=edit('Third','i3');
  assert.equal(pending.length,1,'later Saves wait for the first reply');
  reply(0);while(pending.length<2)await tick();
  assert.equal(pending[1].payload.content,'Third');assert.equal(pending[1].options.expectedRevision,2);
  reply(1);assert.deepEqual(await Promise.all([first,second,third]),[true,true,true]);
  assert.equal(pending.length,2);assert.equal(t.data.tasks[0].comments[0].text,'Third');
});

test('opening an Inbox item whose task was deleted keeps the Inbox and says so',async()=>{
  const toasts=[],routeErrors=[],opened=[];let inboxReads=0;
  const t=fixture({
    app:{context:()=>({view:'inbox'}),toast:(...args)=>toasts.push(args),openTask:id=>opened.push(id)},
    api:{inbox:async()=>{inboxReads++;return {items:[],nextCursor:null,unreadCount:0,filteredCount:0};}},
    transport:{reload:async scope=>{if(scope.routeErrors!==false){routeErrors.push('404');return {stale:false};}return {stale:false,unavailable:true};}},
  });
  try{
    await t.controller.openNotification({id:'n1',readAt:1,destinationAvailable:true,taskId:'gone-task'});
    assert.deepEqual(routeErrors,[],'the page does not turn into Page not found');
    assert.deepEqual(toasts,[['This item is no longer available','info']]);assert.deepEqual(opened,[]);
    assert.equal(inboxReads,1,'the Inbox reloads so the item shows as unavailable');
  }finally{t.controller.dispose();}
});

test('a restored comment replaces its tombstone and tells the task page',async()=>{
  const restored=[];
  const t=fixture({facade:{commentRestored:(...args)=>restored.push(args)}});
  const task=t.data.tasks[0];
  task.comments.push({id:'c3',deleted:true,deletedAt:40000,text:'',revision:2});
  t.transport.commands.execute=async(...args)=>{t.commandCalls.push(args);return {entities:[{id:'c3',projectId:'p1',taskId:'opaque-task',authorId:'u1',authorName:'Nico',rootId:'c3',replyToId:null,content:'Back again',mentions:[],createdAt:30,editedAt:null,deletedAt:null,revision:3}],events:[{id:'a3'}],replayed:false};};
  assert.equal(await t.controller.restoreComment({task,comment:task.comments[0]}),true);
  assert.deepEqual(t.commandCalls[0].slice(0,2),['discussion.comment.restore',{commentId:'c3'}]);
  assert.equal(t.commandCalls[0][2].expectedRevision,2);
  assert.equal(task.comments[0].text,'Back again');assert.equal(task.comments[0].deleted,false);
  assert.deepEqual(restored,[['ONE-101','c3']]);
});

