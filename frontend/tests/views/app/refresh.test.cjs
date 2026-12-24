// views/app.js: in-place refreshes keep titles, focus, input and loaded feeds.
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootApp, settle } = require('../../support/dom.cjs');
const { ApiError } = require('../../../src/data/api-client.js');

for(const replacement of [null,'modal','drawer'])test(`epic reopening updates its own drawer and preserves a replacement ${replacement||'none'}`,async()=>{
 const t=bootApp({route:'roadmap'}),epic=t.D.epics.find(item=>item.state==='done'&&item.end);
 t.A.openPeek(epic.id);await settle();assert.equal(t.d.querySelector('.peek .chip').textContent,'Done');
 t.A.reopenEpic(epic.id);assert.equal(t.commands.length,1);
 let input,drawer;
 if(replacement){
  if(replacement==='drawer')t.A.openPeek(t.D.epics.find(item=>item.id!==epic.id).id);
  drawer=t.d.querySelector('.peek');t.A.openModal('task');input=t.d.querySelector('.modal [name="title"]');
  input.value='Next draft';input.focus();input.setSelectionRange(2,5);
 }
 t.commands[0].resolve({entities:[{entityType:'epic',id:epic.id,state:'planning',revision:(epic.revision??1)+1}],events:[]});await settle();
 if(replacement){
  assert.equal(t.d.querySelector('.peek'),drawer);assert.equal(t.d.querySelector('.modal [name="title"]'),input);
  assert.equal(input.value,'Next draft');assert.equal(t.d.activeElement,input);assert.equal(input.selectionStart,2);assert.equal(input.selectionEnd,5);
 }else{
  assert.equal(t.d.querySelector('.peek .chip').textContent,'Planning');
  assert([...t.d.querySelectorAll('.peek-actions button')].some(button=>button.textContent==='Mark as done'));
 }
});

test('selecting another project from a task leaves its route and displays the selected Board',async()=>{
 const t=bootApp({route:'task/BIR-079'});
 const destination=t.D.projects.find(project=>project.id!==t.A.context().projectId),read=name=>t.reads.calls.filter(call=>call[0]===name).map(call=>call[1]);
 await t.bridge.selectProject(destination.id);
 assert.equal(t.w.location.hash,`#/board/${destination.key}`);assert.equal(t.A.context().view,'board');assert.equal(t.A.context().projectId,destination.id);
 assert.equal(t.d.querySelector('.task-page'),null);assert(t.d.querySelector('.board'));
 assert.deepEqual(read('board'),[destination.id]);assert.deepEqual(read('task'),[]);
});

for(const kind of ['track','epic','milestone','unblock','task','project','user'])test(`a late ${kind} save preserves the replacement modal and all its fields`,async()=>{
 const t=bootApp({route:'roadmap'}),writes=()=>t.calls.filter(call=>['command','updateUser'].includes(call.method)).length;
 t.D.epics.forEach(epic=>epic.projectId=t.D.tracks.find(track=>track.id===epic.trackId).projectId);
 const target=kind==='unblock'?'BIR-079':kind==='user'?'robin':null;
 t.A.openModal(kind,target);
 const form=t.d.querySelector('.modal form');assert(form,kind);
 for(const [name,value] of Object.entries({name:'Saved name',title:'Saved title',start:'2026-10-01',date:'2026-10-02',key:'NEW',trackId:t.D.tracks.find(track=>track.projectId===t.A.context().projectId).id,epicId:t.D.epics.find(epic=>epic.projectId===t.A.context().projectId&&epic.state!=='done').id})){
  const field=form.querySelector(`[name="${name}"]`);if(field)field.value=value;
 }
 const method={track:'saveTrack',epic:'saveEpic',milestone:'saveMilestone',unblock:'saveBlock',task:'saveTask',project:'saveProjectNew',user:'saveUser'}[kind];
 t.A[method]({target:form,preventDefault(){}},target,kind);
 assert.equal(writes(),1,'the valid form started a save');
 t.A.closeOverlays();t.A.openModal('task');
 const next=t.d.querySelector('.modal form'),title=next.querySelector('[name="title"]'),desc=next.querySelector('[name="desc"]');
 title.value='Unsent next title';desc.value='Unsent next description';desc.focus();desc.setSelectionRange(2,6);
 if(kind==='user')t.answer('updateUser',{displayName:'Saved name',isActive:true,isAdmin:false,revision:2});else t.answer('command',{entities:[],events:[]});await settle();
 assert.equal(t.d.querySelector('.modal form'),next);assert.equal(title.value,'Unsent next title');assert.equal(desc.value,'Unsent next description');
 assert.equal(t.d.activeElement,desc);assert.equal(desc.selectionStart,2);assert.equal(desc.selectionEnd,6);
 if(kind==='track'){
  t.A.closeOverlays();t.A.openModal('track');const current=t.d.querySelector('.modal form');current.querySelector('[name="name"]').value='Another track';
  t.A.saveTrack({target:current,preventDefault(){}});t.answer('command',{entities:[],events:[]});await settle();assert.equal(t.d.querySelector('.modal'),null,'completion still closes its own open form');
 }
});

for(const [action,mode,opener] of [['Block task','block','.block-task-action'],['Unblock task','unblock','.unblock-action'],['Edit block reason','block','.block-edit-action']])for(const replacement of [false,true])test(`${action} repaints the task page${replacement?' once a dialog opened during the save closes':''}`,async()=>{
 const t=bootApp({route:'task/BIR-079',prepare(D){
 const task=D.tasks.find(item=>item.id==='BIR-079');task.internalId='task-1';
 task.block=action==='Block task'?null:{id:'block-1',reason:'Waiting on vendor',revision:1,by:D.session.userId,at:1700000000000,mentions:[]};
 }});
 const accepted=command=>mode==='unblock'?{entityType:'taskBlock',id:'block-1',taskId:'task-1',resolved:true}:{entityType:'taskBlock',id:action==='Block task'?'block-2':'block-1',taskId:'task-1',reason:command.payload.reason,createdBy:t.D.session.userId,createdAt:1700000100,revision:2,mentions:[]};
 t.d.querySelector(`.task-page ${opener}`).focus();t.A.openModal(mode,'BIR-079');
 const form=t.d.querySelector('.modal form');form.querySelector('[name="reason"]').value=mode==='block'?'Waiting on legal':'';
 t.A.saveBlock({target:form,preventDefault(){}},'BIR-079',mode);assert.equal(t.commands.length,1,'the save started');
 let draft;
 if(replacement){t.A.closeOverlays();t.A.openModal('task');draft=t.d.querySelector('.modal [name="title"]');draft.value='Next draft';draft.focus();}
 t.commands[0].resolve({entities:[accepted(t.commands[0])],events:[]});await settle();await settle();
 if(replacement){
  assert.equal(t.d.querySelector('.modal [name="title"]'),draft);assert.equal(draft.value,'Next draft');
  t.A.closeOverlays();
 }
 assert.equal(t.d.querySelector('.modal'),null);
 const block=t.d.querySelector('.task-page .task-block');
 if(mode==='unblock')assert.equal(block,null);else assert.equal(block?.querySelector('p')?.textContent,'Waiting on legal');
});

test('Edit epic shows the saved title in the drawer it was opened from',async()=>{
 const t=bootApp({route:'roadmap',api:{command:async command=>({entities:[{entityType:'epic',id:command.payload.epicId,title:command.payload.title,revision:2}],events:[]})}});
 t.D.epics.forEach(epic=>epic.projectId=t.D.tracks.find(track=>track.id===epic.trackId).projectId);
 const epic=t.D.epics.find(item=>item.projectId===t.A.context().projectId&&item.state!=='done');
 t.A.openPeek(epic.id);await settle();t.A.openModal('epic',epic.id);
 const form=t.d.querySelector('.modal form');form.querySelector('[name="title"]').value='Renamed from the drawer';
 t.A.saveEpic({target:form,preventDefault(){}},epic.id);await settle();await settle();
 assert.equal(t.d.querySelector('.modal'),null);
 assert.equal(t.d.querySelector('.peek #peek-title').textContent,'Renamed from the drawer');
});

test('the Edit epic and Edit milestone dialogs send only the fields the person changed',async()=>{
 const t=bootApp({route:'roadmap'});
 t.D.epics.forEach(epic=>epic.projectId=t.D.tracks.find(track=>track.id===epic.trackId).projectId);
 const epic=t.D.epics.find(item=>item.projectId===t.A.context().projectId&&item.state!=='done'),milestone=t.D.milestones[0];
 t.A.openModal('epic',epic.id);
 let form=t.d.querySelector('.modal form');form.querySelector('[name="title"]').value='Renamed in the dialog';
 t.A.saveEpic({target:form,preventDefault(){}},epic.id);await settle();
 t.A.openModal('milestone',milestone.id);
 form=t.d.querySelector('.modal form');form.querySelector('[name="desc"]').value='A new goal';
 t.A.saveMilestone({target:form,preventDefault(){}},milestone.id);await settle();
 assert.deepEqual(t.commands.map(command=>[command.operation,command.payload]),[['epic.update',{epicId:epic.id,title:'Renamed in the dialog'}],['milestone.update',{milestoneId:milestone.id,description:'A new goal'}]]);
});

test('Keep my changes closes an Unblock dialog that its conflict reload re-rendered',async()=>{
 // Someone else saved revision 2 after this page loaded revision 1.
 let task,revision=2;const expected=[];
 const command=async({expectedRevision})=>{
 expected.push(expectedRevision);
 if(expectedRevision!==revision)throw new ApiError('record changed; latest revision is 2',{status:409,code:'revision_conflict'});
 revision=3;Object.assign(task,{block:null,revision});return {entities:[],events:[]};
 };
 // As in production, the task read repaints the page and its open dialog.
 const t=bootApp({route:'task/BIR-079',api:{command},reads:{task:async()=>{task.revision=revision;t.A.refresh();return {};}},prepare(D){
 task=D.tasks.find(item=>item.id==='BIR-079');Object.assign(task,{internalId:'task-1',revision:1});
 task.block={id:'block-1',reason:'Waiting on vendor',revision:1,by:D.session.userId,at:1700000000000,mentions:[]};
 }});
 t.A.openModal('unblock','BIR-079');const form=t.d.querySelector('.modal form');
 t.A.saveBlock({target:form,preventDefault(){}},'BIR-079','unblock');await settle();await settle();
 assert.equal(form.isConnected,false,'the reload re-rendered the dialog');
 const keep=[...t.d.querySelectorAll('.modal [data-recovery-conflict] button')].find(button=>button.textContent==='Keep my changes');
 assert(keep,'the dialog shows the conflict');keep.click();await settle();await settle();
 assert.deepEqual(expected,[1,2]);assert.equal(t.d.querySelector('.modal'),null);
});

test('a completed epic action cannot dismiss a dialog opened above its still-mounted drawer',async()=>{
 const t=bootApp({route:'roadmap',prepare(D){D.tasks=[];}});
 const epic=t.D.epics.find(item=>item.state!=='done');t.A.openPeek(epic.id);const drawer=t.d.querySelector('.peek');
 t.A.closeEpic(epic.id);assert.equal(t.commands.length,1);t.A.openModal('task');assert(drawer.isConnected);
 const input=t.d.querySelector('.modal [name="title"]');input.value='Next task draft';input.focus();
 t.commands[0].resolve({entities:[],events:[]});await settle();
 assert.equal(t.d.querySelector('.modal [name="title"]'),input);assert.equal(input.value,'Next task draft');assert.equal(t.d.activeElement,input);
});

/** Boot with a fixed layout; `prepare(window)` can replace the collaboration controller before the views load. */
const boot = (route = 'task/BIR-079', prepare) => bootApp({ route, media: () => true, layout: true, prepare: (_D, w) => prepare?.(w) });

test('document titles follow the view and the account menu keeps unsaved profile input', () => {
  const t=boot(),task=t.D.tasks.find(task=>task.id==='BIR-079');
  assert.equal(t.d.title,`${task.id} · ${task.title} · oneloop`);
  task.title='Updated task';t.A.updateDocumentTitle();assert.equal(t.d.title,'BIR-079 · Updated task · oneloop');
  t.A.nav('profile');assert.equal(t.d.title,'Profile · oneloop');
  const input=t.d.querySelector('.settings input[name="name"]'),chip=t.d.querySelector('.me-chip');input.value='Unsaved name';chip.focus();t.A.userMenu({currentTarget:chip});
  assert.equal(t.d.querySelector('.menu button'),t.d.activeElement);assert.equal(t.d.querySelector('.settings input[name="name"]'),input);assert.equal(input.value,'Unsaved name');
  t.d.dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.equal(t.d.activeElement,chip);assert.equal(t.d.querySelector('.menu'),null);
  t.A.nav('board');assert.equal(t.d.title,'Board · Birch Grove · oneloop');t.D.session=null;t.A.refresh();assert.equal(t.d.title,'oneloop');
});

test('renders keep an unchanged sidebar, so a click that spans one still lands', () => {
  const t=boot('roadmap'),sidebar=t.d.querySelector('.sidebar'),board=sidebar.querySelector('.nav-item[title="Board"]');
  board.focus();t.A.refresh();
  assert.equal(t.d.querySelector('.sidebar'),sidebar,'an unchanged sidebar is kept');
  assert.equal(t.d.activeElement,board,'focus stays on the same control');
  t.A.nav('board');
  assert.notEqual(t.d.querySelector('.sidebar'),sidebar,'a changed sidebar is replaced');
  assert(t.d.querySelector('.sidebar .nav-item[title="Board"]').classList.contains('on'));
});

test('Roadmap refreshes keep focus on the focused epic, milestone, grip or track menu button', () => {
  const t=boot('roadmap'),epic=t.d.querySelector('[data-epic]').dataset.epic,milestone=t.d.querySelector('[data-milestone]').dataset.milestone;
  for(const selector of [`[data-epic="${epic}"]`,`[data-milestone="${milestone}"]`,'.lane[data-track="t2"] .grip','.lane[data-track="t2"] .kebab']){
    t.d.querySelector(selector).focus();t.A.refreshRoadmap();
    assert(t.d.activeElement.matches(selector),selector);
  }
  // Two tracks share a name, and the focused one is then renamed elsewhere: its own grip keeps focus.
  const track=id=>t.D.tracks.find(item=>item.id===id),grip='.lane[data-track="t4"] .grip';
  track('t4').name=track('t2').name;t.A.refreshRoadmap();
  t.d.querySelector(grip).focus();t.A.refreshRoadmap();assert(t.d.activeElement.matches(grip),'a shared name');
  track('t4').name='Renamed elsewhere';t.A.refreshRoadmap();assert(t.d.activeElement.matches(grip),'a rename');
});

test('the task feed shows load states, refreshes in place and ignores unmounted or stale callbacks', () => {
  const t=boot('task/BIR-079',w=>{w.OneloopCollaboration={bind(_app,facade){w.testFacade=facade;return {beforeRender(){},mount(){}};}};}),task=t.D.tasks.find(item=>item.id==='BIR-079');
  assert(t.d.querySelector('.timeline').textContent.includes('Loading activity'));
  t.w.testFacade.taskPage(task.id,{loaded:false,loading:false,error:true,hasMore:false,background:false});assert(t.d.querySelector('.timeline').textContent.includes('Could not load activity'));assert(t.d.querySelector('.timeline button')?.textContent.includes('Retry'));
  t.w.testFacade.taskPage(task.id,{loaded:true,loading:false,error:false,hasMore:false,background:false});assert(t.d.querySelector('.timeline').textContent.includes('No activity yet'));
  task.comments=[{id:'root',who:'robin',ts:1000,text:'First note',mentions:[],parentId:null},{id:'reply',who:'taylorwu',ts:2000,text:'First reply',mentions:[],parentId:'root',replyToId:'root'}];task.activity=[];t.A.refresh();
  const replyButton=()=>t.d.querySelector('[data-comment="reply"] .reply-action');
  let focused=replyButton();assert(focused);focused.focus();
  t.w.testFacade.taskPage(task.id,{loaded:true,loading:false,error:false,hasMore:false,background:true});
  assert.equal(t.d.activeElement,focused);assert.equal(replyButton(),focused);
  let serializations=0;task.comments.toJSON=()=>{serializations++;return [...task.comments];};
  task.comments[1].text='Changed reply';t.w.testFacade.taskPage(task.id,{loaded:true,loading:false,error:false,hasMore:false,background:true});
  // The reply was drawn again; focus goes back to its Reply, not to the line above that names the comment it answers.
  assert.notEqual(replyButton(),focused);assert.equal(t.d.activeElement,replyButton());assert(t.d.querySelector('[data-comment="reply"]').textContent.includes('Changed reply'));
  assert.equal(serializations,1,'one feed serialization per callback');
  t.A.nav('board');serializations=0;t.w.testFacade.taskPage(task.id,{loaded:true});assert.equal(serializations,0,'unmounted feeds are not serialized');
  t.A.openTask(task.id);assert(t.d.querySelector('[data-comment="reply"]').textContent.includes('Changed reply'));
  const other=t.D.tasks.find(item=>item.id!==task.id);t.A.openTask(other.id);serializations=0;t.w.testFacade.taskPage(task.id,{loaded:true});assert.equal(serializations,0,'stale task callbacks do not replace the mounted snapshot');
});

test('a reply being written stays in its box while new comments arrive in the chat', () => {
  const t=boot('task/BIR-079',w=>{w.OneloopCollaboration={bind(_app,facade){w.testFacade=facade;return {beforeRender(){},mount(){}};}};}),task=t.D.tasks.find(item=>item.id==='BIR-079');
  task.comments=[{id:'root',who:'robin',ts:1000,text:'First note',mentions:[],parentId:null}];task.activity=[];
  t.w.testFacade.taskPage(task.id,{loaded:true,loading:false,error:false,hasMore:false,background:false});
  t.A.replyComment(task.id,'root');const input=t.d.getElementById('cmtIn');input.value='Half a reply';input.dispatchEvent(new t.w.Event('input',{bubbles:true}));
  task.comments=[...task.comments,{id:'late',who:'blairq',ts:3000,text:'Arrived while you wrote',mentions:[],parentId:null}];
  t.w.testFacade.taskPage(task.id,{loaded:true,loading:false,error:false,hasMore:false,background:true});
  assert(t.d.querySelector('[data-comment="late"]'),'the new comment shows at once');
  assert.equal(t.d.getElementById('cmtIn'),input);assert.equal(input.value,'Half a reply');assert(t.d.querySelector('.reply-context-quote').textContent.includes('First note'));
});

test('the comment box being written in keeps its place on screen while new comments arrive above it', () => {
  const t=boot('task/BIR-079',w=>{w.OneloopCollaboration={bind(_app,facade){w.testFacade=facade;return {beforeRender(){},mount(){}};}};}),task=t.D.tasks.find(item=>item.id==='BIR-079');
  task.comments=[{id:'root',who:'robin',ts:1000,text:'First note',mentions:[],parentId:null}];task.activity=[];
  const arrive=()=>{task.comments=[...task.comments,{id:`late-${task.comments.length}`,who:'blairq',ts:2000+task.comments.length,text:'Arrived',mentions:[],parentId:null}];t.w.testFacade.taskPage(task.id,{loaded:true,loading:false,error:false,hasMore:false,background:true});};
  arrive();
  // jsdom lays nothing out: here the box sits under the chat's rows, 50 px each, and the page shows 0 to 500 px.
  const panel=t.d.querySelector('.task-page'),home=t.d.querySelector('.comment-composer-home');let offset=200;
  const top=()=>offset+50*t.d.querySelectorAll('.timeline [data-comment]').length-panel.scrollTop;
  home.getBoundingClientRect=()=>({top:top(),bottom:top()+120});
  t.d.getElementById('cmtIn').focus();arrive();
  assert.equal(panel.scrollTop,50);assert.equal(top(),300,'the rows above move up and the box stays where it was');
  // A box that doesn't show, or doesn't have focus, leaves the page where it is.
  offset=600;arrive();assert.equal(panel.scrollTop,50);
  offset=200;t.d.getElementById('cmtIn').blur();arrive();assert.equal(panel.scrollTop,50);
});

test('count refreshes keep the focused task description', () => {
  const t=boot(),input=t.d.getElementById('task-description');
  input.value='Keep this unsent task description';input.focus();
  t.D.projectTaskCounts||={};t.D.projectTaskCounts[t.A.context().projectId]={open:99,done:1,blocked:2};
  t.A.refreshCounts();
  assert.equal(t.d.getElementById('task-description'),input);assert.equal(t.d.activeElement,input);
  assert.equal(input.value,'Keep this unsent task description');assert.equal(t.d.querySelector('.sidebar .nav-item[title="Board"] .end').textContent,'99');
});

test('a full refresh keeps an unsaved title with its focus and selection', () => {
  const { w, d } = bootApp({ route: 'task/BIR-079', media: () => true });
  const field = d.querySelector('.tp-title'); field.focus(); field.value = 'Unsaved title during refresh'; field.setSelectionRange(3, 9);
  w.App.refresh();
  assert.equal(d.activeElement, d.querySelector('.tp-title')); assert.equal(d.activeElement.value, field.value); assert.equal(d.activeElement.selectionStart, 3); assert.equal(d.activeElement.selectionEnd, 9);
});

test('the epic drawer chart draws no NaN bars for an ongoing epic without history', () => {
  const { w, d } = bootApp({ route: 'task/BIR-079', media: () => true });
  const ongoing = w.DATA.epics.find(epic => !epic.end); ongoing.weekly = [0, 0, 0, 0]; w.App.openPeek(ongoing.id);
  for (const rect of d.querySelectorAll('.peek svg rect')) { assert.notEqual(rect.getAttribute('height'), 'NaN'); assert.notEqual(rect.getAttribute('y'), 'NaN'); }
});

test('searchable selects expose combobox roles and stay open through a deferred background refresh', async t => {
  const { w, d } = bootApp({ route: 'task/BIR-079', media: () => true });
  const trigger = d.querySelector('#select-tpEpic'); w.App.popSelect({ preventDefault() {}, currentTarget: trigger }, 'tpEpic');
  assert.equal(trigger.getAttribute('aria-expanded'), 'true'); assert.equal(trigger.getAttribute('aria-haspopup'), 'listbox');
  const search = d.querySelector('[role=combobox]'), list = d.querySelector('[role=listbox]');
  assert(search); assert.equal(search.getAttribute('aria-controls'), list.id);
  assert(d.getElementById(search.getAttribute('aria-activedescendant'))); assert(list.querySelector('[aria-selected=true]'));
  // Background renders retry every 100 ms while a picker is open.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  w.App.refreshBackground(); t.mock.timers.tick(350);
  t.mock.timers.reset();
  assert.equal(d.querySelector('[role=combobox]'), search);
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); assert.equal(trigger.getAttribute('aria-expanded'), 'false');
});
