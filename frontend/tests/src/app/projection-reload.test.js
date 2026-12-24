import assert from 'node:assert/strict';
import test from 'node:test';
import {createProjectionReload,createSignInLoad,routeScope} from '../../../src/app/projection-reload.js';
import {createBootstrapController} from '../../../src/data/bootstrap-controller.js';
import {createReadController} from '../../../src/data/read-controller.js';
import {createLegacyData,hydrateLegacyData,mergeEpicTaskPage,reconcileCommandResult} from '../../../src/data/projection-store.js';
import {ApiError} from '../../../src/data/api-client.js';
import {normalizeBoardFilters} from '../../../src/data/board-filters.js';
import {settle,useGlobals,waitFor} from '../../support/helpers.cjs';

const projection=(projectId,extra={})=>({timeZone:projectId,session:{userId:'u1',isAdmin:true},users:[{id:'u1',name:'Owner',isAdmin:true,isActive:true}],
  projects:[{id:'p1',name:'One',taskPrefix:'ONE',revision:1},{id:'p2',name:'Two',taskPrefix:'TWO',revision:1}],memberships:[],
  tracks:[{id:'t1',projectId,name:'Track',position:1,revision:1}],epics:[{id:'e1',projectId,trackId:'t1',title:'Epic',startDate:'2026-01-01',state:'active',position:1,revision:1}],
  milestones:[],tasks:[],selectedProjectId:projectId,view:'roadmap',...extra});
const view=(id,projectId='p1')=>({id,projectId,trackId:'t1',epicId:'e1',taskKey:id.toUpperCase(),title:id,description:'',status:'planning',position:1,createdAt:1,updatedAt:1,revision:1,assigneeIds:[],activeBlock:null});

/** A page with held API calls and the real bootstrap and read controllers. */
function page(context){
  const data=createLegacyData();hydrateLegacyData(data,projection(context.projectId));
  const calls=[],waiting=[];
  const held=name=>(...args)=>new Promise((resolve,reject)=>{
    calls.push({name,args,options:args.at(-1),resolve,reject});
    for(const waiter of waiting.filter(item=>calls.length>=item.count)){waiting.splice(waiting.indexOf(waiter),1);waiter.resolve();}
  });
  const api={bootstrap:held('bootstrap'),task:held('task'),epicTasks:held('epicTasks'),epicActivity:held('epicActivity'),roadmap:held('roadmap'),roadmapLanes:held('roadmapLanes'),boardView:held('boardView'),board:held('board')};
  const bootstrap=createBootstrapController({api,data}),reads=createReadController({api,data});
  const app={context:()=>context,refresh(){},refreshCounts(){},refreshRoadmap(){},refreshTask(){},namePage(){}};
  const recovery={refreshSucceeded(){},refreshFailed(){},handleRouteError(){}};
  const bridge={readPanel:async options=>context.peek?reads.epic(context.peek,options):{stale:false}};
  const reload=createProjectionReload({data,bootstrap,reads,getApp:()=>app,getBridge:()=>bridge,getRecovery:()=>recovery,location:{get hash(){return context.hash??'#/roadmap';}}});
  return {data,calls,bootstrap,reads,reload,next:name=>calls.find(call=>call.name===name&&!call.done&&(call.done=true)),
    /** Resolves once the page has called the API `count` times. */
    called:count=>calls.length>=count?Promise.resolve():new Promise(resolve=>waiting.push({count,resolve}))};
}

test('a live refresh lets the task someone is opening load, then refreshes it',async()=>{
  const t=page({view:'task',taskId:'ONE-2',projectId:'p1',hash:'#/task/ONE-2'});
  const opening=t.reads.task('ONE-2'),live=t.reload({background:true});
  await settle();
  assert.deepEqual(t.calls.map(call=>call.name),['task'],'the refresh waits for the task read');
  assert.equal(t.calls[0].options.signal.aborted,false);
  t.next('task').resolve(view('one-2'));
  assert.equal((await opening).stale,false);
  await waitFor(()=>t.calls.length===2);
  const bootstrap=t.next('bootstrap');assert.equal(bootstrap.options.taskId,'ONE-2');
  bootstrap.resolve(projection('p1',{view:'task',tasks:[view('one-2')]}));
  assert.equal((await live).stale,false);
});

test('a live refresh that arrives after the person went to a task of another project leaves that page its data',async()=>{
  const context={view:'board',projectId:'p1',board:{},hash:'#/board/p1'};const t=page(context);
  const live=t.reload({background:true});
  await waitFor(()=>t.calls.length===1);
  Object.assign(context,{view:'task',taskId:'TWO-1',projectId:'p2',hash:'#/task/TWO-1'});
  t.next('bootstrap').resolve(projection('board-of-p1',{view:'board'}));
  assert.equal((await live).stale,true);
  assert.equal(t.data.timeZone,'p1','the old page\'s answer replaces nothing');
});

test('a full live refresh keeps its answer when a refresh of the same page\'s view starts meanwhile',async()=>{
  const context={view:'roadmap',projectId:'p1',hash:'#/roadmap/p1'};const t=page(context);
  // A full refresh after a reconnect, then a hint that reads only the Roadmap again.
  const full=t.reload({background:true,projectId:'p1'});
  await waitFor(()=>t.calls.length===1);
  t.reload({background:true,projectId:'p1',viewOnly:true,hints:[{entityType:'epic'}]});
  await waitFor(()=>t.calls.length===2);assert.equal(t.calls[1].name,'roadmapLanes');
  t.next('bootstrap').resolve(projection('after-reconnect'));
  assert.equal((await full).stale,false);
  assert.equal(t.data.timeZone,'after-reconnect','the changes made while the tab was away arrive');
});

test('a live refresh of the old project waits for a project switch and then lets it stand',async()=>{
  const context={view:'board',projectId:'p1',board:{}};const t=page(context);
  const switching=t.bootstrap.load({projectId:'p2',view:'board'}),live=t.reload({background:true,projectId:'p1',viewOnly:true,hints:[{entityType:'epic'}]});
  await settle();
  assert.equal(t.calls.length,1);assert.equal(t.calls[0].options.signal.aborted,false);
  t.next('bootstrap').resolve(projection('p2',{view:'board'}));
  assert.equal((await switching).stale,false);context.projectId='p2';
  assert.equal((await live).stale,true);
  assert.equal(t.calls.length,1,'no refresh of the project left behind');assert.equal(t.data.timeZone,'p2');
});

test('a live refresh without a project refreshes the project chosen meanwhile',async()=>{
  const context={view:'roadmap',projectId:'p1'};const t=page(context);
  const switching=t.bootstrap.load({projectId:'p2',view:'roadmap'}),live=t.reload({background:true});
  await settle();t.next('bootstrap').resolve(projection('p2'));await switching;context.projectId='p2';
  await waitFor(()=>t.calls.length===2);const refresh=t.next('bootstrap');assert.equal(refresh.options.projectId,'p2');
  refresh.resolve(projection('p2'));assert.equal((await live).stale,false);assert.equal(t.data.timeZone,'p2');
});

test('a refresh with the epic drawer open reads the drawer tasks again',async()=>{
  const t=page({view:'roadmap',projectId:'p1',peek:'e1'});
  const live=t.reload({background:true});
  await waitFor(()=>t.calls.length===1);t.next('bootstrap').resolve(projection('p1'));
  await waitFor(()=>t.calls.length===3);
  t.next('epicTasks').resolve({items:[view('t1'),view('t2')],nextCursor:null,total:2});
  t.next('epicActivity').resolve({items:[],nextCursor:null});
  assert.equal((await live).stale,false);
  assert.deepEqual(t.data.epicPageInfo.e1.taskIds,['t1','t2']);
});

test('a live refresh of an account page reloads the pages already shown, passively',async()=>{
  const requests=[],context={view:'users',projectId:'p1'};
  const data=createLegacyData();hydrateLegacyData(data,projection('p1'));
  const bootstrap={idle:async()=>{},load:async()=>({stale:false})},reads={idle:async()=>{}};
  const bridge={readPanel:async()=>({stale:false}),loadCurrentRoute:async options=>{requests.push(options);return {stale:false};}};
  const reload=createProjectionReload({data,bootstrap,reads,getApp:()=>({context:()=>context,namePage(){}}),getBridge:()=>bridge,getRecovery:()=>({refreshSucceeded(){}}),location:{hash:'#/users'}});
  await reload({background:true});await reload();
  assert.deepEqual(requests,[{refresh:true,background:true},{refresh:true,background:false}]);
});

test('a refresh that removes the shown project names it when leaving',async()=>{
  const context={view:'task',projectId:'p2',taskId:'TWO-1'},toasts=[];
  const data=createLegacyData();hydrateLegacyData(data,projection('p2'));
  const app={context:()=>context,toast:(...args)=>toasts.push(args),nav:(view,options)=>{context.view=view;context.projectId=options?.projectId??context.projectId;},namePage(){}};
  const bootstrap={idle:async()=>{},load:async()=>{hydrateLegacyData(data,{...projection('p1'),projects:[{id:'p1',name:'One',taskPrefix:'ONE',revision:1}]});return {stale:false};}};
  const reload=createProjectionReload({data,bootstrap,reads:{idle:async()=>{}},getApp:()=>app,getBridge:()=>null,getRecovery:()=>({refreshSucceeded(){}}),location:{hash:'#/task/TWO-1'}});
  await reload({background:true});
  assert.deepEqual(context,{view:'board',projectId:'p1',taskId:'TWO-1'});
  assert.deepEqual(toasts,[['You no longer have access to Two.','info']]);
});

test('a refresh that shows the admin role is gone leaves an admin page or dialog and says why',async()=>{
  for(const [view,modal] of [['users',null],['storage',null],['settings',null],['roadmap',{type:'user',id:'u2'}]]){
    const context={view,projectId:'p1',modal},toasts=[],calls=[];
    const data=createLegacyData();hydrateLegacyData(data,projection('p1'));
    const app={context:()=>({...context}),toast:(...args)=>toasts.push(args),nav:(next,options)=>{calls.push(['nav',next,options?.discard]);context.view=next;},closeOverlays:()=>{calls.push(['close']);context.modal=null;},namePage(){},refreshRoadmap(){},refreshCounts(){}};
    const bootstrap={idle:async()=>{},load:async()=>{hydrateLegacyData(data,{...projection('p1'),session:{userId:'u1',isAdmin:false},users:[{id:'u1',name:'Owner',isAdmin:false,isActive:true}]});return {stale:false};}};
    const reload=createProjectionReload({data,bootstrap,reads:{idle:async()=>{}},getApp:()=>app,getBridge:()=>({loadCurrentRoute:async()=>assert.fail('the admin page is not read again')}),getRecovery:()=>({refreshSucceeded(){}}),location:{hash:`#/${view}`}});
    await reload({background:true});
    assert.deepEqual(calls,modal?[['close']]:[['nav','board',true]],view);
    assert.deepEqual(toasts,[['You no longer have admin access.','info']],view);
  }
});

/** The browser's local storage, holding `entries`. */
function storage(entries={}){
  const values=new Map(Object.entries(entries));
  return {getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,String(value)),removeItem:key=>values.delete(key),values};
}

test('the address decides what the bootstrap loads, and the project on screen fills in for an address without one',()=>{
  const app={context:()=>({projectId:'p1'})},projects=[{id:'p1',key:'ONE',earlierPrefixes:[]},{id:'p2',key:'TWO',earlierPrefixes:['OLD']}];
  const onScreen=(hash,scope)=>routeScope(hash,projects,app,scope);
  assert.deepEqual(onScreen('#/task/ONE-1'),{taskId:'ONE-1',view:'task'});
  for(const name of ['TWO','old','p2'])assert.deepEqual(onScreen(`#/board/${name}`),{projectId:'p2',view:'board'},name);
  const filters=normalizeBoardFilters({search:'x',assigneeIds:['u1']});
  assert.deepEqual(onScreen('#/board/TWO?search=x&assignee=u1'),{projectId:'p2',view:'board',filters},'a filtered Board comes with its cards');
  assert.deepEqual(onScreen('#/board/TWO?search=x',{projectId:'p2'}),{projectId:'p2',view:'board',filters:normalizeBoardFilters({search:'x'})},'also for a load that names the project by its ID');
  for(const scope of [{projectId:'p1'},{projectId:'p2',view:'board'}])assert.deepEqual(onScreen('#/board/TWO?search=x',scope),{view:'board',...scope},'a load that names another project or page leaves the filters out');
  assert.deepEqual(onScreen('#/roadmap/TWO'),{projectId:'p2',view:'roadmap'});
  assert.deepEqual(onScreen('#/knowledge/TWO/tree/guides'),{projectId:'p2',view:'metadata'});
  assert.deepEqual(onScreen('#/inbox'),{projectId:'p1',view:'metadata'});
  assert.deepEqual(routeScope('#/board/TWO',[],null),{projectId:'TWO',view:'board'},'before the projects load, the server finds the project');
  assert.deepEqual(routeScope('',[],null),{view:'roadmap'});
});

test('an unavailable destination is reported to the caller instead of the page when asked',async()=>{
  const routeErrors=[],context={view:'inbox',projectId:'p1'};
  const data=createLegacyData();hydrateLegacyData(data,projection('p1'));
  const missing=new ApiError('task not found',{status:404,code:'not_found'});
  const bootstrap={idle:async()=>{},load:async scope=>{if(scope.taskId)throw missing;return {stale:false};}};
  const reload=createProjectionReload({data,bootstrap,reads:{idle:async()=>{}},getApp:()=>({context:()=>context,refresh(){},namePage(){}}),getBridge:()=>null,getRecovery:()=>({handleRouteError:error=>routeErrors.push(error),refreshSucceeded(){}}),location:{hash:'#/inbox'}});
  assert.deepEqual(await reload({taskId:'gone',routeErrors:false}),{stale:false,unavailable:true});
  assert.deepEqual(routeErrors,[]);
  assert.deepEqual(await reload({taskId:'gone'}),{stale:false,error:missing},'so that Retry keeps the error page');
  assert.deepEqual(routeErrors,[missing]);
});

test('a reload that brings what the address names opens its page, as after Retry or once someone has access',async()=>{
  const context={view:'notfound',projectId:'p1'},steps=[],added=[];
  const data=createLegacyData();hydrateLegacyData(data,projection('p1'));
  const bootstrap={idle:async()=>{},load:async()=>{const next=projection('p1');hydrateLegacyData(data,{...next,projects:[...next.projects,...added]});return {stale:false};}};
  const app={context:()=>({...context}),resolveRoute(){if(data.projects.some(item=>item.key==='NEW'))Object.assign(context,{view:'board',projectId:'p3'});},refreshCounts(){},refreshAfterDialog:()=>steps.push('page'),namePage(){}};
  let failure=null;const bridge={readPanel:async()=>{steps.push('panel');return {stale:false};},loadCurrentRoute:async options=>{steps.push(options);if(failure)throw failure;return {stale:false};}};
  const reload=createProjectionReload({data,bootstrap,reads:{idle:async()=>{}},getApp:()=>app,getBridge:()=>bridge,getRecovery:()=>({refreshSucceeded(){},clearPageError:()=>steps.push('error cleared'),handleRouteError:error=>steps.push(error)}),location:{hash:'#/board/NEW'}});
  await reload({background:true});assert.deepEqual(steps.splice(0),['panel'],'the project is still missing');
  added.push({id:'p3',name:'New',taskPrefix:'NEW',revision:1});
  await reload();assert.deepEqual(steps.splice(0),['error cleared','page',{reuseBootstrap:true,background:false}]);
  // Its error page is gone by then, so a load that fails shows its own.
  context.view='notfound';failure=new ApiError('Busy',{status:503});
  await assert.rejects(reload({background:true}),failure);assert.deepEqual(steps,['error cleared','page',{reuseBootstrap:true,background:true},failure]);
});

test('a reload asks once more for the task of a file\'s address, as after Retry, unless the server refused that file',async()=>{
  for(const [pageError,loads] of [['503',1],['loading',1],[null,1],['404',0],['403',0]]){
    const steps=[],data=createLegacyData();hydrateLegacyData(data,projection('p1'));
    const app={context:()=>({view:'notfound',projectId:'p1'}),resolveRoute(){},refreshCounts(){},refreshAfterDialog(){},namePage(){}};
    const reload=createProjectionReload({data,bootstrap:{idle:async()=>{},load:async()=>({stale:false})},reads:{idle:async()=>{}},getApp:()=>app,getBridge:()=>({readPanel:async()=>({stale:false}),loadCurrentRoute:async()=>{steps.push('route');return {stale:false};}}),getRecovery:()=>({pageError,refreshSucceeded(){},clearPageError:()=>steps.push('error cleared')}),location:{hash:'#/file/v1'}});
    await reload({background:pageError!=='loading'});assert.deepEqual(steps,loads?['error cleared','route']:[],String(pageError));
  }
});

test('a full refresh of the Board uses the cards its bootstrap carries, unless a column shows more than its first page',async()=>{
  const empty={nextCursor:null,total:0};
  const boardProjection=()=>projection('p1',{view:'board',boardPages:{planning:{nextCursor:'page-2',total:2},inProgress:empty,inReview:empty,done:empty},tasks:[view('t1')]});
  for(const deeper of [false,true]){
    const t=page({view:'board',projectId:'p1',board:{},hash:'#/board'});
    hydrateLegacyData(t.data,boardProjection());t.reads.adoptBoard('p1');
    if(deeper){const more=t.reads.moreBoard('planning');await t.called(1);t.next('board').resolve({items:[view('t2')],nextCursor:null,total:2});await more;}
    const live=t.reload({background:true}),before=t.calls.length;
    await t.called(before+1);t.next('bootstrap').resolve(boardProjection());await settle();
    assert.deepEqual(t.calls.slice(before).map(call=>call.name),deeper?['bootstrap','boardView']:['bootstrap']);
    if(deeper){
      t.next('boardView').resolve({planning:{items:[view('t1')],nextCursor:'page-2',total:2},inProgress:{items:[],...empty},inReview:{items:[],...empty},done:{items:[],...empty},counts:{}});
      await t.called(before+3);t.next('board').resolve({items:[view('t2')],nextCursor:null,total:2});
    }
    assert.equal((await live).stale,false);
    assert.deepEqual(t.data.tasks.map(task=>task.internalId),deeper?['t1','t2']:['t1']);
  }
});

test('a hint that a column was re-spaced reads the Board again, and the cards take the server\'s order',async()=>{
  const t=page({view:'board',projectId:'p1',board:{},hash:'#/board/p1'});
  const card=(id,position)=>({...view(id),position});
  const empty={items:[],nextCursor:null,total:0},board=planning=>({planning:{items:planning,nextCursor:null,total:planning.length},inProgress:empty,inReview:empty,done:empty,counts:{planning:planning.length}});
  // The Board draws a column's cards in the order the projection holds them.
  const order=()=>t.data.tasks.filter(task=>task.state==='planning').map(task=>task.internalId);
  const read=t.reads.board('p1');await t.called(1);t.next('boardView').resolve(board([card('a',1),card('b',2)]));await read;
  // The move put c between a and b, but found no room there: the server re-spaced the column.
  reconcileCommandResult(t.data,{entities:[{entityType:'task',...card('c',1536),revision:2}]});
  const live=t.reload({background:true,projectId:'p1',viewOnly:true,hints:[{entityType:'task',entityId:'c',entityRevision:2,respaced:true}]});
  await t.called(2);
  assert.equal(t.calls[1].name,'boardView');
  t.next('boardView').resolve(board([card('a',1024),card('c',1536),card('b',2048)]));
  assert.equal((await live).stale,false);
  assert.deepEqual(order(),['a','c','b']);
});

test('a checklist hint gives its Board card the new counts with one task read',async()=>{
  const t=page({view:'board',projectId:'p1',board:{},hash:'#/board/p1'});
  const empty={items:[],nextCursor:null,total:0};
  const read=t.reads.board('p1');await t.called(1);
  t.next('boardView').resolve({planning:{items:[view('t1')],nextCursor:null,total:1},inProgress:empty,inReview:empty,done:empty,counts:{planning:1}});await read;
  const live=t.reload({background:true,projectId:'p1',viewOnly:true,hints:[{entityType:'checklist',entityId:'t1',taskId:'t1',entityRevision:1}]});
  await t.called(2);await settle();
  // A checklist change moves no card, so the column counts stay as they are.
  assert.deepEqual(t.calls.slice(1).map(call=>call.name),['task']);
  t.next('task').resolve({...view('t1'),checklistDone:1,checklistTotal:2,checklistVersion:1});
  assert.equal((await live).stale,false);
  const card=t.data.tasks.find(task=>task.internalId==='t1');
  assert.deepEqual([card.checklistDone,card.checklistTotal],[1,2]);
});

/** A sign-in of `person` on a page that shows `context`; the bootstrap records each load and answers with `answer`. */
function signInPage(context,answer=async()=>({stale:false}),person='u1'){
  const loads=[],bootstrap={load:async scope=>{loads.push(scope);return answer(scope);}};
  const signIn=createSignInLoad({bootstrap,api:{},data:{session:{id:'s1',userId:person},projects:[]},getApp:()=>context&&{context:()=>context},location:{get hash(){return context?.hash??'#/board';}}});
  return {signIn,loads};
}

/** A first visit to the Board, or to `hash`, with the real bootstrap controller; `answer` answers each bootstrap read. */
function firstVisit(answer,hash='#/board'){
  const data=createLegacyData(),reads=[];
  const api={bootstrap:async scope=>{reads.push(scope);return answer(reads.length);}};
  const signIn=createSignInLoad({bootstrap:createBootstrapController({api,data}),api,data,getApp:()=>null,location:{hash}});
  return {data,api,reads,signIn};
}

test('the first load after the session check uses the read that started with it',async()=>{
  const t=firstVisit(()=>projection('p1',{view:'board'}));
  t.signIn.prefetch();
  t.data.session={id:'s1',userId:'u1'};
  assert.equal((await t.signIn.load()).stale,false);
  assert.deepEqual(t.reads,[{view:'board'}]);
  assert.equal(t.data.bootstrapView,'board');
});

test('a filtered Board address loads with one bootstrap, whose cards the Board takes for its filters',async()=>{
  const filters=normalizeBoardFilters({search:'x',blocked:true}),empty={nextCursor:null,total:0};
  // The server names the filter its Board pages were read for.
  const boardFilter={search:'x',trackIds:[],epicIds:[],assigneeIds:[],noAssignee:false,blocked:true};
  const t=firstVisit(()=>projection('p1',{view:'board',boardFilter,boardPages:{planning:{nextCursor:null,total:1},inProgress:empty,inReview:empty,done:empty},tasks:[view('t1')]}),'#/board/p1?search=x&blocked=1');
  t.signIn.prefetch();
  t.data.session={id:'s1',userId:'u1'};
  await t.signIn.load();
  assert.deepEqual(t.reads.map(scope=>[scope.projectId,scope.view,scope.filters]),[['p1','board',filters]]);
  // A Board read would fail here: this API has none.
  assert.equal(createReadController({api:t.api,data:t.data}).adoptBoard('p1',{search:'x',blocked:true}),true);
  assert.deepEqual(t.data.tasks.map(task=>task.internalId),['t1']);
});

test('a session change drops the read that started with the session check',async()=>{
  // Someone who must change their password: the server refuses the first read.
  const t=firstVisit(count=>{if(count===1)throw new ApiError('Change your password first',{status:412,code:'precondition_failed'});return projection('p1',{view:'board'});});
  t.signIn.prefetch();
  t.data.session={id:'s1',userId:'u1',temporary:true};t.signIn.sessionChanged(t.data.session);
  t.data.session={id:'s1',userId:'u1'};
  assert.equal((await t.signIn.load()).stale,false);
  assert.equal(t.reads.length,2);
});

test('signing in again loads the project the address names, or else the one on screen',async()=>{
  for(const [hash,projectId] of [['#/board/p2','p2'],['#/inbox','p1']]){
    const {signIn,loads}=signInPage({view:'board',projectId:'p1',board:{},hash});
    signIn.sessionChanged();
    await signIn.load();
    assert.deepEqual(loads.map(scope=>scope.projectId),[projectId],hash);
  }
});

test('a first sign-in loads the default project',async()=>{
  const {signIn,loads}=signInPage(null);
  signIn.sessionChanged();
  await signIn.load();
  assert.deepEqual(loads,[{view:'board'}]);
});

test('a project the account can no longer open loads the default project, and a task only metadata',async()=>{
  const gone=new ApiError('project not found',{status:404,code:'not_found'});
  const board=signInPage({view:'board',projectId:'p2',board:{},hash:'#/board/p2'},async scope=>{if(scope.projectId)throw gone;return {stale:false};});
  board.signIn.sessionChanged();await board.signIn.load();
  assert.deepEqual(board.loads,[{projectId:'p2',view:'board'},{view:'board'}]);
  const task=signInPage({view:'task',projectId:'p2',taskId:'TWO-1',hash:'#/task/TWO-1'},async scope=>{if(scope.taskId)throw gone;return {stale:false};});
  task.signIn.sessionChanged();await task.signIn.load();
  assert.deepEqual(task.loads,[{taskId:'TWO-1',view:'task'},{view:'metadata'}]);
});

test('a new tab sends this browser\'s last switch with its one read, and shows the answer to whoever signed in',async t=>{
  useGlobals(t,{localStorage:storage({'oneloop.project':JSON.stringify({userId:'u1',projectId:'p2'})})});
  // The server opens the switch for the person who made it, and the first project for anyone else.
  for(const [person,project] of [['u1','p2'],['u2','p1']]){
    const visit=firstVisit(()=>projection(project,{session:{userId:person,isAdmin:true},users:[{id:person,name:person,isAdmin:true,isActive:true}]}));
    visit.signIn.prefetch();
    visit.data.session={id:'s1',userId:person};
    await visit.signIn.load();
    assert.deepEqual(visit.reads,[{view:'board',lastSwitch:{userId:'u1',projectId:'p2'}}],person);
    assert.equal(visit.data.timeZone,project,`${person} sees the project of the read for them`);
  }
});

test('a switch to a project its person can no longer open is forgotten, but only by its person',async t=>{
  const remembered=storage({'oneloop.project':JSON.stringify({userId:'u1',projectId:'p2'})});useGlobals(t,{localStorage:remembered});
  // The server opens the first project, for the person who can no longer open the switch as for anyone else.
  for(const [person,kept] of [['u2',true],['u1',false]]){
    const {signIn,loads}=signInPage(null,async()=>({stale:false,projection:{selectedProjectId:'p1'}}),person);
    await signIn.load();
    assert.deepEqual(loads,[{view:'board',lastSwitch:{userId:'u1',projectId:'p2'}}],person);
    assert.equal(remembered.values.has('oneloop.project'),kept,person);
  }
});

/** Lanes of p1 that hold most of 2026, with a view of March to May. */
const heldLanes=()=>({projectId:'p1',window:{from:'2026-01-01',to:'2026-12-31'},shown:{from:'2026-03-01',to:'2026-06-01',anchor:'2026-04-15'},sections:{},trackCounts:{},overdue:0,firstDay:null,lastDay:null,open:[],late:[],days:{},marks:{},limits:{days:400,marks:400,changeDays:3660}});
const lanesRead=(extra={})=>({sections:[],overdue:1,firstDay:null,lastDay:null,open:[],late:[],days:{from:'2026-03-01',to:'2026-06-01',sections:[]},limits:{days:400,marks:400,changeDays:3660},...extra});

test('a teammate\'s change to a task reads that task with the Roadmap\'s counts and the days the lanes hold of its section, in one read',async()=>{
  const t=page({view:'roadmap',projectId:'p1'});
  t.data.roadmap=heldLanes();
  const live=t.reload({background:true,projectId:'p1',viewOnly:true,hints:[{entityType:'task',entityId:'t1'},{entityType:'task_block',entityId:'b1',taskId:'t2'}]});
  await t.called(1);await settle();
  assert.deepEqual(t.calls.map(call=>[call.name,call.args[1]]),[['roadmapLanes',{from:'2026-01-01',to:'2026-12-31',marks:0,tasks:['t1','t2'],sections:[]}]]);
  t.next('roadmapLanes').resolve({...projection('p1'),tracks:[],milestones:[],lanes:lanesRead({tasks:[view('t1')],days:{from:'2026-01-01',to:'2026-12-31',sections:[]}})});
  assert.equal((await live).stale,false);
  assert.deepEqual([t.data.roadmap.open,t.data.roadmap.overdue,t.data.roadmap.window],[[],1,{from:'2026-01-01',to:'2026-12-31'}]);
});

test('a teammate\'s track or milestone change reads the Roadmap\'s tracks, epics and milestones alone, and an epic\'s change the lanes in view too',async()=>{
  const t=page({view:'roadmap',projectId:'p1'});
  t.data.roadmap=heldLanes();
  const lanes=t.data.roadmap;
  const renamed=t.reload({background:true,projectId:'p1',viewOnly:true,hints:[{entityType:'track',entityId:'t1'},{entityType:'milestone',entityId:'m1'}]});
  await t.called(1);await settle();
  assert.deepEqual(t.calls.map(call=>call.name),['roadmap'],'no lanes and no bootstrap');
  t.next('roadmap').resolve({...projection('p1'),projectId:'p1',tracks:[{id:'t1',projectId:'p1',name:'Renamed',position:1,revision:2}],lanes:null});
  assert.equal((await renamed).stale,false);
  assert.equal(t.data.tracks.find(track=>track.id==='t1').name,'Renamed');
  assert.equal(t.data.roadmap,lanes,'the lanes stay as they are');
  const moved=t.reload({background:true,projectId:'p1',viewOnly:true,hints:[{entityType:'epic',entityId:'e1'}]});
  await t.called(2);await settle();
  assert.deepEqual(t.calls.slice(1).map(call=>[call.name,call.args[1]]),[['roadmapLanes',{from:'2026-03-01',to:'2026-06-01',anchor:'2026-04-15'}]]);
  t.next('roadmapLanes').resolve({...projection('p1'),projectId:'p1',lanes:lanesRead()});
  assert.equal((await moved).stale,false);
});

test('a teammate\'s epic change reads the lanes, then an open epic drawer',{timeout:5_000},async()=>{
  const t=page({view:'roadmap',projectId:'p1',peek:'e1'});
  t.data.roadmap=heldLanes();
  t.reload({background:true,projectId:'p1',viewOnly:true,hints:[{entityType:'epic',entityId:'e1'}]});
  await t.called(1);await settle();
  assert.deepEqual(t.calls.map(call=>call.name),['roadmapLanes'],'the lanes come with the epics, which say whether the open one is still there');
  t.next('roadmapLanes').resolve({...projection('p1'),projectId:'p1',lanes:lanesRead()});
  await t.called(3);
  assert.deepEqual(t.calls.slice(1).map(call=>call.name),['epicTasks','epicActivity']);
});

// Without the drawer read, the last calls never come and the test times out.
test('a live task change re-reads the open epic drawer with the Roadmap, after a Load more someone started',{timeout:5_000},async()=>{
  const t=page({view:'roadmap',projectId:'p1',peek:'e1'});
  mergeEpicTaskPage(t.data,'e1',[view('t1'),view('t2')],{nextCursor:'after-t2',total:3});
  const more=t.reads.moreEpicTasks('e1');
  const live=t.reload({background:true,projectId:'p1',viewOnly:true,hints:[{entityType:'task',entityId:'t1'}]});
  await settle();
  const loading=t.next('epicTasks');assert.equal(loading.options.cursor,'after-t2');
  assert.deepEqual(t.calls.map(call=>call.name),['epicTasks'],'the live read waits for Load more');
  loading.resolve({items:[view('t3')],nextCursor:null,total:3});
  assert.equal((await more).stale,false);assert.equal(loading.options.signal.aborted,false,'Load more is never cancelled');
  await t.called(2);t.next('roadmapLanes').resolve(projection('p1'));
  await t.called(4);
  assert.deepEqual(t.calls.map(call=>call.name),['epicTasks','roadmapLanes','epicTasks','epicActivity'],'the Roadmap and the drawer are read again');
  const drawer=t.next('epicTasks');assert.equal(drawer.options.cursor,undefined,'the drawer reads its tasks again from the first');
  drawer.resolve({items:[{...view('t1'),title:'Renamed by a teammate'},view('t2'),view('t3')],nextCursor:null,total:3});
  t.next('epicActivity').resolve({items:[],nextCursor:null});
  assert.equal((await live).stale,false);
  assert.deepEqual(t.data.epicPageInfo.e1.taskIds,['t1','t2','t3'],'as many tasks as the drawer showed');
  assert.equal(t.data.tasks.find(task=>task.internalId==='t1').title,'Renamed by a teammate');
});
