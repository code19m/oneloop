// views/app.js: project access, users, settings, profile and storage administration.
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootApp, settle, tick } = require('../../support/dom.cjs');
const { ApiError } = require('../../../src/data/api-client.js');

test('Settings can page through the directory and add an eligible account from a later page',async()=>{
 const requests=[];
 const users=async({afterUsername})=>{
  requests.push(afterUsername);
  return afterUsername?{users:[{id:'last',username:'zulu',displayName:'Zulu',isActive:true,isAdmin:false,revision:1}],nextCursor:null}:{users:Array.from({length:50},(_,i)=>({id:`u${i}`,username:`account${i}`,displayName:`Account ${i}`,isActive:false,isAdmin:false,revision:1})),nextCursor:'account49'};
 };
 const t=bootApp({route:'settings',api:{users},prepare(D){D.users=D.users.filter(user=>user.id===D.session.userId);D.adminUsers={ids:[],loaded:false,nextCursor:null};}});
 await t.bridge.loadCurrentRoute();
 const more=[...t.d.querySelectorAll('button')].find(button=>button.textContent==='Load more users');assert(more,'Settings exposes the next account page even if the first has no eligible users');
 assert(!t.d.querySelector('.settings').textContent.includes('No users to add'),'a partial directory is not exhaustive');
 t.A.loadMoreUsers();await settle();
 assert.deepEqual(requests,[undefined,'account49']);
 const trigger=t.d.getElementById('select-addMember');t.A.popSelect({preventDefault(){},currentTarget:trigger},'addMember');
 const search=t.d.querySelector('.pop-search');search.value='Zulu';search.dispatchEvent(new t.w.Event('input',{bubbles:true}));
 t.d.querySelector('.pop-opt').click();await settle();
 assert.deepEqual(t.commands.map(command=>[command.operation,command.payload]),[['membership.add',{projectId:t.A.context().projectId,userId:'last',manageRoadmap:false,manageBoard:false}]]);
});

/** A projection with a second project the viewer cannot access. */
function withSecretProject(user = 'blairq', route = 'task/BIR-079', prepare = () => {}, options = {}) {
  return bootApp({ ...options, route, media: () => true, prepare: D => {
    D.session.userId = user; const p = D.projects.find(item => item.id === 'p2'); p.name = 'Secret project'; p.members = [];
    D.tracks.push({ id: 'secret-track', projectId: p.id, name: 'Secret track', order: 1 }); D.epics.push({ id: 'secret-epic', trackId: 'secret-track', title: 'Secret epic', state: 'active', start: '2026-01-01', end: '2026-12-01', done: 0, total: 1 });
    D.tasks.push({ id: 'SEC-001', trackId: 'secret-track', epicId: 'secret-epic', title: 'Secret task', state: 'planning', created: Date.now(), attachments: [{ id: 'secret-file', name: 'private.png', size: 10, previewKind: 'image', url: 'blob:private' }] });
    D.tasks.find(t => t.id === 'BIR-079').attachments = [{ id: 'member-file', name: 'member.png', size: 10, previewKind: 'image', url: 'blob:member' }]; prepare(D);
  } });
}

/** Boot with a fixed layout. */
const bootWithLayout = (route, options) => bootApp({ route, media: () => true, layout: true, ...options });

test('members see only their projects, files and routes; secret tasks, epics and attachments stay hidden', () => {
 const t=withSecretProject();assert(t.d.querySelector('.tp-title'));t.A.projectMenu({currentTarget:t.d.querySelector('.switcher-btn')});assert(!t.d.querySelector('.menu').textContent.includes('Secret project'));t.A.closeOverlays();
 t.A.previewAttachment('BIR-079','member-file');assert(t.d.querySelector('.file-dialog'));t.d.querySelector('[data-file-close]').click();assert.equal(t.A.setAttachmentTemporary('BIR-079','member-file',true),false);
 let prevented=false;assert.equal(t.A.downloadAttachment({preventDefault(){prevented=true;}},'SEC-001','secret-file'),false);assert(prevented);t.A.previewAttachment('SEC-001','secret-file');assert(!t.d.querySelector('.file-dialog'));t.A.openPeek('secret-epic');assert(!t.d.querySelector('.peek'));
 t.A.openTask('SEC-001');assert(t.d.querySelector('.page-error'));assert(!t.d.querySelector('.tp-title'));assert(!t.d.querySelector('#app').textContent.includes('Secret task'));
});

test('direct routes to a hidden task are denied to members but open for administrators', () => {
 const t=withSecretProject('blairq','task/SEC-001');assert(t.d.querySelector('.page-error'));assert(!t.d.querySelector('.tp-title'));
 const admin=withSecretProject('taylorwu','task/SEC-001');assert.equal(admin.d.querySelector('.tp-title').value,'Secret task');admin.A.previewAttachment('SEC-001','secret-file');assert(admin.d.querySelector('.file-dialog'));
});

test('losing membership closes previews, redacts Inbox rows and leaves account pages usable', async () => {
 const t=withSecretProject();
 t.A.previewAttachment('BIR-079','member-file');t.D.projects[0].members=t.D.projects[0].members.filter(m=>m.userId!=='blairq');t.A.refresh();assert(!t.d.querySelector('.file-dialog'));assert(!t.d.querySelector('.tp-title'));
 // The server sends an unavailable notification without its task's or project's names; the page adds none it still knows.
 t.A.nav('inbox');t.answer('inbox',{items:[{id:'retained',eventType:'task.assigned',actorUserId:'taylorwu',projectId:'p1',taskId:'bir-079',destinationAvailable:false,createdAt:Math.floor(Date.now()/1000)}],nextCursor:null,unreadCount:1,filteredCount:1});await settle();
 const page=t.d.querySelector('.inbox-page');assert(page.textContent.includes('Task unavailable'));assert(!page.textContent.includes('Birch Grove'));assert(!page.textContent.includes('BIR-079'));assert(!page.textContent.includes('Flexible reading'));
 t.A.nav('roadmap');assert(t.d.querySelector('.page-empty').textContent.includes('No projects available'));t.A.openModal('pool');assert(!t.d.querySelector('.modal'));t.A.nav('profile');assert(t.d.querySelector('[name="name"]'));
});

for(const [route,page] of [['board','.board .card[data-task="BIR-079"]'],['roadmap','#rmScroll']])test(`a first project replaces the empty ${route} page when it arrives`, () => {
 const t=withSecretProject('blairq',route,D=>{D.projects[0].members=D.projects[0].members.filter(m=>m.userId!=='blairq');});
 assert.match(t.d.querySelector('#main').textContent,/No projects available/);
 // A live reload brings the new membership, then repaints.
 t.D.projects[0].members.push({userId:'blairq',permissions:['manage_board']});t.A.refresh();
 assert.doesNotMatch(t.d.querySelector('#main').textContent,/No projects available/);
 assert(t.d.querySelector(`#main ${page}`));assert.equal(t.d.querySelector('.switcher-btn').getAttribute('aria-label'),'Project: Birch Grove');
 assert.equal(t.w.location.hash,`#/${route}/BIR`,'the address then names the project');
});

test('ending the session closes open previews and the task page', () => {
 const t=withSecretProject();t.A.previewAttachment('BIR-079','member-file');assert(t.d.querySelector('.file-dialog'));t.D.session=null;t.A.refresh();assert(!t.d.querySelector('.file-dialog'));assert(!t.d.querySelector('.tp-title'));
});

test('unknown routes show a page error and keep their address', async () => {
const missing=bootApp({route:'missing'});assert(missing.d.querySelector('.page-error').textContent.includes('Page not found'));assert.equal(missing.w.location.hash,'#/missing');
// A task the page does not have is the server's to find; the route loader shows its answer.
const bad=bootApp({route:'task/BAD',reads:{task:async()=>{throw new ApiError('Task not found',{status:404,code:'not_found'});}}});
await bad.bridge.loadCurrentRoute().catch(error=>bad.w.Recovery.handleRouteError(error));
assert(bad.d.querySelector('.page-error'));assert.equal(bad.w.location.hash,'#/task/BAD');
});

test('Users is admin-only in navigation and at its direct route', () => {
const {w,d,A}=bootApp({route:'users',prepare:D=>{D.users.find(u=>u.id===D.session.userId).admin=false;}});assert(d.querySelector('.page-error').textContent.includes('Access denied'));assert(!d.querySelector('.user-row'));assert.equal(w.location.hash,'#/users');A.userMenu({currentTarget:d.querySelector('.me-chip')});assert(!d.querySelector('.profile-menu').textContent.includes('Users'));
});

test('row actions open the right editor, Pool promotion keeps its title and navigation dismisses stale overlays', () => {
const {w,d,A,D}=bootApp({route:'roadmap',actions:true});A.openPeek(D.epics.find(e=>e.title==='Reading summaries').id);assert(d.querySelector('.peek'));A.nav('users');assert(!d.querySelector('.peek'));d.querySelector('.user-row').click();assert(d.querySelector('.modal').textContent.includes('Edit user'));A.nav('board');assert(!d.querySelector('.modal'));A.openModal('pool');d.querySelector('.pool-promote').click();assert.equal(d.querySelector('.modal input[name="title"]').value,'Date pickers');w.location.hash='#/profile';w.dispatchEvent(new w.HashChangeEvent('hashchange'));assert(!d.querySelector('.modal'));assert.equal(d.querySelector('.topbar h1').textContent,'Profile');
});

test('Users pages load 50 at a time and project Settings keep member access separate', async () => {
 const account=i=>({id:'page-user-'+i,username:'page-user-'+String(i).padStart(3,'0'),displayName:'Page user '+i,isActive:true,isAdmin:false,revision:1});
 const users=async({afterUsername})=>afterUsername?{users:Array.from({length:50},(_,i)=>account(i+50)),nextCursor:'page-user-099'}:{users:Array.from({length:50},(_,i)=>account(i)),nextCursor:'page-user-049'};
 const t=bootApp({route:'users',api:{users}});
 await t.bridge.loadCurrentRoute();assert.equal(t.d.querySelectorAll('.user-row').length,50);
 t.A.loadMoreUsers();await settle();assert.equal(t.d.querySelectorAll('.user-row').length,100);
 t.A.userMenu({currentTarget:t.d.querySelector('.me-chip')});assert(t.d.querySelector('.profile-menu').textContent.includes('Users'));
 t.A.nav('settings');assert(!t.d.querySelector('.topbar .seg'));assert(t.d.querySelector('.member-access-list'));
});

test('Enter in a project field saves it and leaves it, but not while text is being composed', async () => {
 const t=bootApp({route:'settings',actions:true}),commands=()=>t.commands.map(command=>[command.operation,command.payload]);
 const name=t.d.querySelector('.project-fields [name="name"]'),enter=init=>{const event=new t.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...init});name.dispatchEvent(event);return event;};
 name.focus();name.value='Renamed project';
 assert.equal(enter({isComposing:true}).defaultPrevented,false);assert.equal(t.d.activeElement,name);assert.deepEqual(commands(),[]);
 assert.equal(enter().defaultPrevented,true);await settle();
 assert.notEqual(t.d.activeElement,name);assert(commands().length);for(const command of commands())assert.deepEqual(command,['project.update',{projectId:'p1',name:'Renamed project'}]);
});

test('Enter in the profile name saves through the blur path', async () => {
 const t=bootApp({route:'profile',actions:true}),name=t.d.querySelector('input[name=name]');name.focus();name.value='Taylor Updated';const enter=new t.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true});name.dispatchEvent(enter);assert(enter.defaultPrevented);assert.notEqual(t.d.activeElement,name);
 await settle();assert.deepEqual(t.calls.filter(call=>call.method==='updateProfile').map(call=>call.args[0]),['Taylor Updated']);
});

test('project Settings bound member rows, update loading state in place and search all members', () => {
  const { w, d } = bootApp({ route: 'settings', media: () => true, actions: true });
  const project = w.DATA.projects.find(p => p.id === w.App.context().projectId);
  for (let i = 0; i < 205; i++) { const id = 'member-' + i; w.DATA.users.push({ id, name: 'Member ' + i, username: id, active: true, admin: false }); project.members.push({ userId: id, permissions: [] }); }
  w.App.refreshUsers(); assert.equal(d.querySelectorAll('.member-access-row').length, 100);
  const row = d.querySelector('.member-access-row'); w.DATA.adminUsers = { loading: true }; w.App.refreshUsers({ loadingOnly: true });
  assert.equal(d.querySelector('.member-access-row'), row); assert.equal(d.querySelector('.member-access-list').getAttribute('aria-busy'), 'true');
  [...d.querySelectorAll('button')].find(button => button.textContent === 'Load more members').click(); assert.equal(d.querySelectorAll('.member-access-row').length, 200);
  const search = d.getElementById('member-search'); search.value = 'member-204'; search.dispatchEvent(new w.Event('input', { bubbles: true }));
  assert.equal(d.querySelectorAll('.member-access-row').length, 1); assert.match(d.querySelector('.member-access-row').textContent, /Member 204/);
});

test('lists of people find a name without its accents, by its words in any order', () => {
  const people = [['sm', 'Sofía Marín'], ['sl', 'Sofía Lund'], ['sb', 'Sofía Berg']].map(([id, name]) => ({ id, username: id, name, active: true, admin: false }));
  const boot = route => bootApp({ route, media: () => true, actions: true, prepare: D => {
    D.users.push(...people); D.projects.find(p => p.id === 'p1').members.push({ userId: 'sm', permissions: [] }, { userId: 'sl', permissions: [] });
  } });
  const find = (t, input, text, rows) => {
    input.value = text; input.setSelectionRange(text.length, text.length); input.dispatchEvent(new t.w.Event('input', { bubbles: true }));
    return [...t.d.querySelectorAll(rows)].map(row => row.textContent.trim());
  };
  const settings = boot('settings'), board = boot('board'), task = boot('task/BIR-079');
  assert.deepEqual(find(settings, settings.d.getElementById('member-search'), 'marin sof', '.member-person b'), ['Sofía Marín']);
  settings.d.getElementById('select-addMember').click();
  assert.deepEqual(find(settings, settings.d.querySelector('.pop-search'), 'BERG sof', '.pop-opt'), ['Sofía Berg · sb']);
  board.d.querySelector('[data-filter-key="fAssignee"]').click();
  assert.deepEqual(find(board, board.d.querySelector('.pop-search'), 'marin sof', '.pop-opt .l'), ['Sofía Marín']);
  assert.deepEqual(find(task, task.d.getElementById('cmtIn'), '@marin', '.mention-picker strong'), ['Sofía Marín']);
});

test('Storage failures offer a local Retry and keep loaded usage after a background failure', async () => {
  let fail=true;
  const t=bootWithLayout('storage',{api:{storageUsage:async()=>{if(fail)throw Error('Unavailable');return {budgetBytes:1000,usedBytes:125,pendingDeletionBytes:25,highWatermarkBytes:800,lowWatermarkBytes:700,permanentBytes:100,temporaryBytes:0,projects:[],recentCleanup:[],cleanedRecords:0,reservedBytes:0};}}});
  await tick();assert(t.d.querySelector('.storage-page [role="alert"]')?.textContent.includes('Could not load storage usage'));
  fail=false;await t.A.retryStorageUsage();assert(t.d.querySelector('.storage-amount')?.textContent.includes('125 B'));assert(t.d.querySelector('.storage-breakdown').textContent.includes('Pending deletion'));assert(!t.d.querySelector('.storage-breakdown').textContent.includes('Other usage'));
  fail=true;t.runtime.publish({type:'sse'});await tick();assert(t.d.querySelector('.storage-amount'));assert(t.d.querySelector('.storage-page [role="alert"]')?.textContent.includes('Could not refresh storage usage'));
});

test('temporary passwords show the account, copy exactly, report clipboard failures and clear on session change', async () => {
  const t=bootWithLayout('users'),user={id:'opaque-account-id',username:'review_member',name:'Review Member',active:true};
  t.D.users.push(user);
  const password='A'.repeat(80)+'-example';
  const messages=[],copies=[];
  t.A.toast=(...args)=>messages.push(args);
  Object.defineProperty(t.w.navigator,'clipboard',{configurable:true,value:{writeText:async value=>copies.push(value)}});
    t.A.showTemporaryPassword(user.id,password);
    assert.equal(t.d.querySelector('.temporary-password-meta strong').textContent,user.username);
    assert(!t.d.querySelector('.modal').textContent.includes(user.id));
    assert.equal(t.d.getElementById('tmpPw').textContent,password);
    const copy=t.d.querySelector('[aria-label="Copy temporary password"]');assert.equal(copy.dataset.action,'copyTemporaryPassword');assert(!copy.outerHTML.includes(password));
    await t.A.copyTemporaryPassword();assert.deepEqual(copies,[password]);assert.deepEqual(messages,[['Copied']]);
    t.w.navigator.clipboard.writeText=async()=>{throw Error('Clipboard denied');};
    await t.A.copyTemporaryPassword();assert.equal(messages.length,2);assert.equal(messages[1][1],'error');assert(messages[1][0].includes('copy it manually'));
    assert.equal(t.d.getElementById('tmpPw').textContent,password);
    let finish;t.w.navigator.clipboard.writeText=()=>new Promise(resolve=>{finish=resolve;});
    const pending=t.A.copyTemporaryPassword();t.A.closeOverlays();finish();await pending;assert.equal(messages.length,2);
    t.A.showTemporaryPassword('missing-account',password);assert.equal(t.d.querySelector('.temporary-password-meta strong').textContent,'Account');
    const session=t.D.session;t.D.session=null;t.A.refresh();t.D.session=session;t.A.refresh();
    assert.equal(t.A.context().modal,null);assert.equal(t.d.getElementById('tmpPw'),null);
    t.A.showTemporaryPassword(user.id,password);t.D.session={...session,id:'replacement-session'};t.A.refresh();
    assert.equal(t.A.context().modal,null);assert.equal(t.d.getElementById('tmpPw'),null);
});

test('a temporary password stays reachable when its New user dialog closed while saving',async()=>{
 const t=bootApp({route:'users',prepare(D){D.adminUsers={ids:[],loaded:false,nextCursor:null};}});
 const save=()=>{t.A.openModal('user');const form=t.d.querySelector('.modal form');form.querySelector('[name="username"]').value='newcomer';form.querySelector('[name="name"]').value='New Comer';t.A.saveUser({target:form,preventDefault(){}},'');};
 const answer=(id,temporaryPassword)=>t.answer('createUser',{user:{id,username:'newcomer',displayName:'New Comer',isAdmin:false,isActive:true,mustChangePassword:true,revision:1},temporaryPassword});
 save();t.A.closeOverlays();answer('u-new','Shown-Once-1');await settle();
 assert.equal(t.d.getElementById('tmpPw')?.textContent,'Shown-Once-1','the password opens once nothing else is open');
 t.A.closeOverlays();
 save();t.A.closeOverlays();t.A.openModal('user','robin');answer('u-next','Shown-Once-2');await settle();
 assert.equal(t.d.querySelector('.modal h2').textContent,'Edit user','another open dialog is not replaced');
 t.A.closeOverlays();
 assert.equal(t.d.getElementById('tmpPw')?.textContent,'Shown-Once-2','it opens when that dialog closes');
});

test('Escape in the password prompt closes only the prompt and keeps the dialog behind it',async()=>{
 const t=bootApp({route:'users'});
 const {createAuthController}=require('../../../src/auth/auth-controller.js');
 const auth=createAuthController({api:{serverNow:()=>Date.now()},data:t.D,refresh(){},loadBootstrap:async()=>{},reportError(){}});
 t.A.openModal('user');t.d.querySelector('.modal [name="name"]').value='Typed name';
 t.D.session.authenticatedAt=Date.now()-31*60_000;
 const pending=auth.withRecentAuth(async()=>{});
 t.d.getElementById('reauth-password').dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
 await assert.rejects(pending,error=>error.code==='reauth_cancelled');
 assert.equal(t.d.querySelector('.reauth-layer'),null);
 assert.equal(t.d.querySelector('.modal [name="name"]')?.value,'Typed name');
});

test('Users counts loaded accounts as a lower bound and lists a new account only in its place',async()=>{
 let next;
 const t=bootApp({route:'users',api:{createUser:async()=>next},prepare(D){for(const user of D.users)user.username=user.id;D.adminUsers={ids:['blairq','danaell','robin'],loaded:true,nextCursor:'robin'};}});
 const count=()=>t.d.querySelector('.users-count').textContent,listed=()=>[...t.d.querySelectorAll('.user-row')].map(row=>row.dataset.userId);
 const create=async username=>{
  next={user:{id:`u-${username}`,username,displayName:username,isAdmin:false,isActive:true,mustChangePassword:true,revision:1},temporaryPassword:'Shown-Once'};
  t.A.openModal('user');const form=t.d.querySelector('.modal form');form.querySelector('[name="username"]').value=username;form.querySelector('[name="name"]').value=username;
  t.A.saveUser({target:form,preventDefault(){}},'');await settle();t.A.closeOverlays();
 };
 assert.equal(count(),'3+');
 await create('zz.new');
 assert.deepEqual(listed(),['blairq','danaell','robin'],'an account after the loaded pages waits for its page');assert.equal(count(),'3+');
 await create('carol');
 assert.deepEqual(listed(),['blairq','u-carol','danaell','robin']);assert.equal(count(),'4+');
});

/** End the session the way the auth controller does: private data goes, the page signs out. */
function endSession(t) {
 const session = t.D.session;
 t.w.Recovery.sessionExpired();
 t.D.session = null; t.runtime.publish({ type: 'auth', session: null }); t.w.Recovery.sessionChanged(null); t.A.refresh();
 return session;
}
function signInAgain(t, session) { t.D.session = session; t.runtime.publish({ type: 'auth', session }); t.w.Recovery.sessionChanged(session); t.A.refresh(); }
/** Sign out the way the auth controller does after Sign out asked in this tab: nothing is kept for the person's next sign-in. */
function signOutHere(t) {
 const session = t.D.session;
 t.D.session = null; t.runtime.publish({ type: 'auth', session: null }); t.w.Recovery.sessionChanged(null, { signedOut: true, here: true }); t.A.clearAddress(); t.A.refresh();
 return session;
}
/** Sign out the way the auth controller does when its person signs out in another tab: what they typed here is kept for them. */
function signedOutElsewhere(t) {
 const session = t.D.session;
 t.w.Recovery.keepTyped();
 t.D.session = null; t.runtime.publish({ type: 'auth', session: null }); t.w.Recovery.sessionChanged(null, { signedOut: true }); t.A.clearAddress(); t.A.refresh();
 return session;
}

test('text typed when the session ends waits for the same person to sign in again', () => {
 const t = bootApp({ route: 'task/BIR-079' });
 const description = t.d.getElementById('task-description');
 description.focus(); description.value = 'A description typed before the session ended';
 const comment = t.d.getElementById('cmtIn'); comment.value = 'A comment that took ten minutes to write';
 comment.focus();
 const session = endSession(t);
 const heading = t.d.querySelector('.auth-card h1');
 assert.equal(t.d.activeElement, heading, 'typing goes nowhere instead of into Username');
 assert.equal(t.d.querySelector('[name="username"]').hasAttribute('autofocus'), false);
 assert.equal(t.d.querySelector('.auth-notice').textContent, 'Your session ended. Sign in again to keep what you typed.');
 signInAgain(t, { ...session, id: 'next-session' });
 assert.equal(t.d.getElementById('cmtIn').value, 'A comment that took ten minutes to write');
 assert.equal(t.d.getElementById('task-description').value, 'A description typed before the session ended');
 assert.equal(t.d.activeElement, t.d.getElementById('cmtIn'));
 assert.equal(t.w.Recovery.keepsInput, false, 'it is put back once');
});

test('a description being edited when the session ends opens again with its text for the same person', () => {
 const t = bootApp({ route: 'task/BIR-079', prepare: D => { D.tasks.find(item => item.id === 'BIR-079').desc = 'The saved description'; } });
 t.A.editDescription('BIR-079');
 t.d.getElementById('task-description').value = 'Typed as the session ended';
 const session = endSession(t);
 signInAgain(t, { ...session, id: 'next-session' });
 const description = t.d.getElementById('task-description');
 assert.equal(description?.value, 'Typed as the session ended');
 assert.equal(t.d.activeElement, description);
});

test('a comment still being sent when the session ends is kept for its writer, and closing the tab asks first', async () => {
 const t = bootApp({ route: 'task/BIR-079' });
 t.d.getElementById('cmtIn').value = 'Sent as the session ended'; t.A.addComment('BIR-079'); await settle();
 const session = endSession(t);
 assert.equal(t.d.querySelector('.auth-notice').textContent, 'Your session ended. Sign in again to keep what you typed.');
 assert.equal(t.w.Recovery.hasUnsavedInput(), true, 'closing the tab asks first while it is on its way');
 // The send meets the end of the session, so the comment waits.
 t.commands[0].reject(new t.w.TestApiError('Authentication is required', { status: 401, code: 'unauthorized' })); await settle();
 assert.equal(t.w.Recovery.hasUnsavedInput(), true, 'and while it waits');
 assert.equal(t.w.Recovery.keepsInput, true);
 signInAgain(t, { ...session, id: 'next-session' });
 assert.equal(t.d.getElementById('cmtIn').value, 'Sent as the session ended');
});

test('text typed when the session ends is dropped when someone else signs in', () => {
 const t = bootApp({ route: 'task/BIR-079' });
 t.d.getElementById('cmtIn').value = 'Private draft'; t.d.getElementById('cmtIn').focus();
 const session = endSession(t);
 signInAgain(t, { ...session, id: 'other-session', userId: 'robin' });
 assert.equal(t.w.Recovery.keepsInput, false);
 signInAgain(t, session);
 assert.equal(t.d.getElementById('cmtIn')?.value ?? '', '');
});

test('a dialog open when the session ends comes back with its text for the same person', () => {
 const t = bootApp({ route: 'board' });
 t.A.openModal('task');
 const title = t.d.querySelector('.modal [name="title"]'); title.focus(); title.value = 'A task typed before the session ended';
 const session = endSession(t);
 assert.equal(t.d.querySelector('.modal'), null);
 // Meanwhile the project gets another prefix, and so its Board another address.
 Object.assign(t.D.projects.find(project => project.id === 'p1'), { key: 'NEW', earlierPrefixes: ['BIR'] });
 signInAgain(t, { ...session, id: 'next-session' });
 assert.equal(t.w.location.hash, '#/board/NEW');
 assert.equal(t.d.querySelector('.modal [name="title"]').value, 'A task typed before the session ended');
 assert.equal(t.d.activeElement, t.d.querySelector('.modal [name="title"]'));
 assert.equal(t.w.Recovery.keepsInput, false);
});

test('a kept comment that waits for its task goes when its writer signs out', () => {
 const t = bootApp({ route: 'task/BIR-079' });
 t.d.getElementById('cmtIn').value = 'Private draft'; t.d.getElementById('cmtIn').focus();
 const session = endSession(t);
 // The writer signs in again but can no longer read the task, so the comment waits.
 const task = t.D.tasks.find(item => item.id === 'BIR-079');
 t.D.tasks.splice(t.D.tasks.indexOf(task), 1);
 signInAgain(t, { ...session, id: 'next-session' });
 assert.equal(t.w.Recovery.keepsInput, false, 'the comment was handed to the task page');
 t.D.session = null; t.w.Recovery.sessionChanged(null); t.A.refresh();
 t.D.tasks.push(task);
 signInAgain(t, { userId: 'robin', id: 'robin-session', authenticatedAt: Date.now() });
 t.A.openTask('BIR-079');
 assert.equal(t.d.getElementById('cmtIn').value, '', 'someone else never sees it');
});

test('a sign-out in another tab after the session ended says nothing ended, and keeps what was typed for the same person', () => {
 const t = bootApp({ route: 'profile' });
 const name = t.d.querySelector('.settings [name="name"]');
 name.focus(); name.value = 'Typed as the session ended';
 const session = endSession(t);
 // The same person signs out on purpose in another tab, as the auth controller then does here.
 signedOutElsewhere(t);
 assert.equal(t.d.querySelector('.auth-notice'), null);
 assert.equal(t.w.Recovery.keepsInput, true);
 signInAgain(t, { ...session, id: 'next-session' });
 assert.equal(t.d.querySelector('.settings [name="name"]').value, 'Typed as the session ended');
});

const withChecklist = D => { Object.assign(D.tasks.find(task => task.id === 'BIR-079'), { checklist: [{ id: 'c1', taskId: 'bir-079', title: 'Plan', done: false, revision: 1 }], checklistDone: 0, checklistTotal: 1, checklistVersion: 0 }); };
/** Leave a title, a checklist item's title and a comment of task BIR-079 not saved, and go to the Board. */
async function leaveTaskUnsaved(t) {
 t.bridge.keepTaskDraft('BIR-079', 'title', 'A title not saved');
 t.bridge.updateChecklistItem('BIR-079', 'c1', { title: 'An item title on its way' });
 // A comment that wasn't saved after its page closed waits for its writer.
 t.d.getElementById('cmtIn').value = 'A comment not sent'; t.A.addComment('BIR-079'); await settle();
 t.A.nav('board');
 t.commands.find(command => command.operation === 'discussion.comment.create').reject(new t.w.TestApiError('Service unavailable', { status: 503, code: 'unavailable' })); await settle();
}
/** Leave a Pool item that could not be added: the Pool closed before it was refused, so it waits for the field. */
async function leavePoolItemUnsent(t) {
 t.A.openModal('pool');
 const input = t.d.getElementById('poolAdd'); input.value = 'An idea not added';
 t.A.poolKey({ key: 'Enter', target: input, preventDefault() {} });
 t.A.closeOverlays();
 t.commands.find(command => command.operation === 'pool.create').reject(new t.w.TestApiError('Service unavailable', { status: 503, code: 'unavailable' })); await settle();
}

test('task drafts, checklist titles and unsent comments wait for their person when the session ends by itself', async () => {
 const t = bootApp({ route: 'task/BIR-079', prepare: withChecklist });
 await leaveTaskUnsaved(t);
 const session = endSession(t);
 assert.equal(t.w.Recovery.keepsInput, true);
 signInAgain(t, { ...session, id: 'next-session' });
 t.A.openTask('BIR-079');
 assert.equal(t.bridge.taskDraft('bir-079', 'title')?.value, 'A title not saved');
 assert.equal(t.bridge.checklistDraft('bir-079', 'c1')?.value, 'An item title on its way');
 assert.equal(t.d.getElementById('cmtIn').value, 'A comment not sent');
});

test('a sign-out in the tab forgets its person\'s task drafts, checklist titles and unsent comments', async () => {
 const t = bootApp({ route: 'task/BIR-079', prepare: withChecklist });
 await leaveTaskUnsaved(t);
 const session = signOutHere(t);
 assert.equal(t.w.Recovery.keepsInput, false);
 signInAgain(t, { ...session, id: 'next-session' });
 t.A.openTask('BIR-079');
 assert.equal(t.bridge.taskDraft('bir-079', 'title'), null);
 assert.equal(t.bridge.checklistDraft('bir-079', 'c1'), null);
 assert.equal(t.d.getElementById('cmtIn').value, '');
});

test('a comment on its way when its writer signs out in its tab is not kept for their next sign-in', async () => {
 const t = bootApp({ route: 'task/BIR-079' });
 t.d.getElementById('cmtIn').value = 'Sent as they signed out'; t.A.addComment('BIR-079'); await settle();
 const session = signOutHere(t);
 // The send then meets the ended session.
 t.commands.find(command => command.operation === 'discussion.comment.create').reject(new t.w.TestApiError('Authentication is required', { status: 401, code: 'unauthorized' })); await settle();
 assert.equal(t.w.Recovery.keepsInput, false);
 signInAgain(t, { ...session, id: 'next-session' });
 t.A.openTask('BIR-079');
 assert.equal(t.d.getElementById('cmtIn').value, '');
});

test('a Pool item that could not be added waits for its person when the session ends by itself', async () => {
 const t = bootApp({ route: 'board' });
 await leavePoolItemUnsent(t);
 const session = endSession(t);
 signInAgain(t, { ...session, id: 'next-session' });
 t.A.openModal('pool'); await settle();
 assert.equal(t.d.getElementById('poolAdd').value, 'An idea not added');
});

test('a sign-out in the tab forgets a Pool item that could not be added', async () => {
 const t = bootApp({ route: 'board' });
 await leavePoolItemUnsent(t);
 const session = signOutHere(t);
 signInAgain(t, { ...session, id: 'next-session' });
 t.A.openModal('pool'); await settle();
 assert.equal(t.d.getElementById('poolAdd').value, '');
});

/** Send a Pool item that is still on its way when the Pool closes. */
function sendPoolItem(t) {
 t.A.openModal('pool');
 const input = t.d.getElementById('poolAdd'); input.value = 'An idea on its way';
 t.A.poolKey({ key: 'Enter', target: input, preventDefault() {} });
 t.A.closeOverlays();
 return t.commands.find(command => command.operation === 'pool.create');
}

test('a Pool item on its way when the session ends by itself waits for its person', async () => {
 const t = bootApp({ route: 'board' });
 const sent = sendPoolItem(t);
 const session = endSession(t);
 assert.equal(t.d.querySelector('.auth-notice').textContent, 'Your session ended. Sign in again to keep what you typed.');
 // The item meets the end of the session.
 sent.reject(new t.w.TestApiError('Authentication is required', { status: 401, code: 'unauthorized' })); await settle();
 signInAgain(t, { ...session, id: 'next-session' });
 t.A.openModal('pool'); await settle();
 assert.equal(t.d.getElementById('poolAdd').value, 'An idea on its way');
});

test('a Pool item on its way when its person signs out in its tab is not kept for their next sign-in', async () => {
 const t = bootApp({ route: 'board' });
 const sent = sendPoolItem(t);
 const session = signOutHere(t);
 sent.reject(new t.w.TestApiError('Authentication is required', { status: 401, code: 'unauthorized' })); await settle();
 assert.equal(t.w.Recovery.keepsInput, false);
 signInAgain(t, { ...session, id: 'next-session' });
 t.A.openModal('pool'); await settle();
 assert.equal(t.d.getElementById('poolAdd').value, '');
});

test('a sign-out in another tab keeps the person\'s drafts, checklist titles, unsent comments and Pool items for their next sign-in here', async () => {
 const t = bootApp({ route: 'task/BIR-079', prepare: withChecklist });
 await leaveTaskUnsaved(t);
 await leavePoolItemUnsent(t);
 const session = signedOutElsewhere(t);
 assert.equal(t.d.querySelector('.auth-notice'), null, 'the session didn\'t end by itself');
 assert.equal(t.w.Recovery.keepsInput, true);
 signInAgain(t, { ...session, id: 'next-session' });
 t.A.openTask('BIR-079');
 assert.equal(t.bridge.taskDraft('bir-079', 'title')?.value, 'A title not saved');
 assert.equal(t.bridge.checklistDraft('bir-079', 'c1')?.value, 'An item title on its way');
 assert.equal(t.d.getElementById('cmtIn').value, 'A comment not sent');
 t.A.openModal('pool'); await settle();
 assert.equal(t.d.getElementById('poolAdd').value, 'An idea not added');
});

test('text typed when its person signs out in another tab comes back once they open its page again', () => {
 const t = bootApp({ route: 'task/BIR-079' });
 t.A.editDescription('BIR-079');
 t.d.getElementById('task-description').value = 'A description typed here';
 const comment = t.d.getElementById('cmtIn'); comment.value = 'A comment typed here'; comment.focus();
 const session = signedOutElsewhere(t);
 signInAgain(t, { ...session, id: 'next-session' });
 // The tab forgot its address, so it shows the Board first.
 assert.equal(t.d.getElementById('cmtIn'), null);
 t.A.openTask('BIR-079');
 assert.equal(t.d.getElementById('task-description').value, 'A description typed here');
 assert.equal(t.d.getElementById('cmtIn').value, 'A comment typed here');
 assert.equal(t.w.Recovery.keepsInput, false, 'it is put back once');
});

test('a dialog closes with the address when its person signs out in another tab, and its text never fills another dialog', () => {
 const t = bootApp({ route: 'board' });
 t.A.openModal('task');
 const title = t.d.querySelector('.modal [name="title"]'); title.focus(); title.value = 'A task typed here';
 const session = signedOutElsewhere(t);
 // The same person signs in again, and the Board of the project they left opens.
 signInAgain(t, { ...session, id: 'next-session' }); t.A.resolveRoute(); t.A.refresh();
 assert.equal(t.d.querySelector('.modal'), null);
 // Another dialog opens, and the page is drawn again while it is open.
 t.A.openModal('epic'); t.A.refresh();
 assert.equal(t.d.querySelector('.modal [name="title"]').value, '');
});

test('the sign-in page still focuses Username when nothing typed is waiting', () => {
 const t = bootApp({ route: 'board' });
 endSession(t);
 assert.equal(t.d.activeElement, t.d.querySelector('[name="username"]'));
 assert.equal(t.d.querySelector('.auth-notice').textContent, 'Your session ended. Sign in to continue.');
});

test('a reply typed when the session ends comes back as a reply, and as a comment once its target is gone', async () => {
 for (const removed of [false, true]) {
  const t = bootApp({ route: 'task/BIR-079', prepare(D) { D.tasks.find(task => task.id === 'BIR-079').comments = [{ id: 'c1', who: 'robin', ts: Date.now() - 60_000, text: 'Question', mentions: [], parentId: null }]; } });
  t.A.replyComment('BIR-079', 'c1');
  const input = t.d.getElementById('cmtIn'); input.value = 'My answer'; input.focus();
  const session = endSession(t);
  if (removed) t.D.tasks.find(task => task.id === 'BIR-079').comments = [];
  signInAgain(t, session); await settle();
  // A reply whose comment is missing waits until the page reads its comments again.
  t.answer('comments', { items: [] }); t.answer('taskActivity', { visits: [] }); await settle();
  assert.equal(t.d.getElementById('cmtIn').value, 'My answer');
  assert.equal(!!t.d.querySelector('.collaboration-composer .reply-context'), !removed, removed ? 'a reply to a removed comment' : 'a reply');
 }
});
