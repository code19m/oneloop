// views/app.js: addresses, the projects they name, and history.
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootApp, deferred, settle, waitFor } = require('../../support/dom.cjs');

/** Press the browser's Back and wait for the page it goes to. */
async function back(t) { const before = t.w.location.href; t.w.history.back(); await waitFor(() => t.w.location.href !== before, 'Back changed the page'); await settle(); }

test('an address from before projects had one gets the project on screen in place', () => {
  for (const [route, address] of [['', '#/roadmap/BIR'], ['board', '#/board/BIR'], ['roadmap', '#/roadmap/BIR'], ['settings', '#/settings/BIR'], ['knowledge', '#/knowledge/BIR/tree']]) {
    const t = bootApp({ route });
    assert.equal(t.w.location.hash, address, route); assert.equal(t.w.history.length, 1, route);
  }
});

/** Give project p1 the prefix `NEW` and keep `BIR` as its earlier one. */
const renamed = D => { Object.assign(D.projects.find(project => project.id === 'p1'), { key: 'NEW', taskPrefix: 'NEW', earlierPrefixes: ['BIR'] }); };

test('an address that names its project by ID, by an earlier prefix or in small letters gets the prefix in place, and keeps the rest', () => {
  for (const [route, address] of [
    ['board/p1?search=reader&track=t2', '#/board/NEW?search=reader&track=t2'], ['roadmap/BIR?scale=weeks', '#/roadmap/NEW?scale=weeks'],
    ['settings/bir', '#/settings/NEW'], ['knowledge/new/blob/guides/a%20b.md?section=x', '#/knowledge/NEW/blob/guides/a%20b.md?section=x'],
  ]) {
    const t = bootApp({ route, prepare: renamed });
    assert.equal(t.w.location.hash, address, route); assert.equal(t.w.history.length, 1, route);
    assert.equal(t.A.context().projectId, 'p1', route);
    assert.equal(t.d.querySelector('.page-error'), null, route);
  }
});

test('the address follows a prefix that changes while its Board is open, and typed text keeps its focus', async () => {
  const t = bootApp({ route: 'board/BIR' }), search = () => t.d.querySelector('[data-board-search]');
  search().focus(); search().value = 'read';
  renamed(t.D); t.A.refresh();
  assert.equal(t.w.location.hash, '#/board/NEW'); assert.equal(t.w.history.length, 1);
  assert.equal(t.d.activeElement, search()); assert.equal(search().value, 'read');
  // An address the page hasn't followed yet stays as it is until its hash change, which then opens it.
  t.w.location.hash = '#/roadmap/bir'; t.A.refresh();
  assert.equal(t.w.location.hash, '#/roadmap/bir');
  await waitFor(() => t.w.location.hash === '#/roadmap/NEW', 'the page followed its address');
  assert(t.d.querySelector('.rm-canvas'));
});

/** A file of a task, as the server lists it, and what waits until it shows. */
const plan = { id: 'v1', name: 'plan.txt', size: 1, previewKind: 'text', uploadedAt: 1, state: 'available', contentUrl: '/content/v1' };
const planShows = t => waitFor(() => t.d.querySelector('.file-overlay:not([data-motion-exiting]) h2')?.textContent === 'plan.txt', 'the file opens');

test('a task opened by its ID gets its key in the address in place, so one Back leaves it', async () => {
  const id = '01a2a3e7-5290-7074-82fd-a9d1084b757c', task = D => D.tasks.find(item => item.id === 'BIR-079');
  // The page holds the task, or it comes with the read that the address starts.
  for (const held of [true, false]) {
    let loaded;
    const t = bootApp({
      route: 'board/BIR',
      prepare: D => { loaded = Object.assign(task(D), { internalId: id }); if (!held) D.tasks.splice(D.tasks.indexOf(loaded), 1); },
      reads: { task: async () => { t.D.tasks.push(loaded); return { stale: false, task: loaded }; } },
    });
    t.w.location.hash = `#/task/${id}?file=plan.txt`;
    await waitFor(() => t.A.context().taskId, 'the address was read'); await t.bridge.loadCurrentRoute();
    assert.equal(t.w.location.hash, '#/task/BIR-079?file=plan.txt'); assert.equal(t.w.history.length, 2);
    assert(t.d.querySelector('.task-page')); t.answer('attachments', { items: [plan] }); await planShows(t);
    if (!held) assert.deepEqual(t.reads.calls.filter(([name]) => name === 'counts').map(call => call[1]), ['p1'], 'the sidebar still reads its counts');
    await back(t);
    assert.equal(t.w.location.hash, '#/board/BIR'); assert(t.d.querySelector('.board'));
  }
});

test('a file\'s address without its task opens the file over the task that the server names, and is not found once the server says so', async () => {
  for (const found of [true, false]) {
    const answer = deferred(), t = bootApp({ route: 'file/v1', api: { attachment: () => answer.promise, attachments: async () => ({ items: [plan] }) } });
    const loaded = t.bridge.loadCurrentRoute().catch(failure => t.w.Recovery.handleRouteError(failure));
    assert.equal(t.d.querySelector('.topbar h1').textContent, 'Task'); assert.equal(t.d.querySelector('.content [role="status"]').getAttribute('aria-label'), 'Loading task');
    if (found) answer.resolve({ id: 'v1', taskId: 'bir-079', name: 'plan.txt' }); else answer.reject(new t.w.TestApiError('Not found', { status: 404 }));
    await loaded;
    if (found) { await planShows(t); assert(t.d.querySelector('.task-page')); } else assert.equal(t.d.querySelector('.page-error h2').textContent, 'Page not found');
    assert.equal(t.w.location.hash, found ? '#/task/BIR-079?file=plan.txt' : '#/file/v1'); assert.equal(t.w.history.length, 1);
  }
});

test('a file\'s address waits for its task until the server refuses it, so a reload asks again only after another failure', async () => {
  for (const [status, waits] of [[503, true], [404, false], [403, false]]) {
    const t = bootApp({ route: 'file/v1', api: { attachment: async () => { throw new t.w.TestApiError('no answer', { status }); } } });
    assert(t.A.awaitsTask());
    await t.bridge.loadCurrentRoute().catch(failure => t.w.Recovery.handleRouteError(failure));
    assert(t.d.querySelector('.page-error')); assert.equal(t.A.awaitsTask(), waits, String(status));
  }
});

test('the address of a comment leads to it whatever was open or had the focus', async () => {
  const comments = [{ id: 'c1', who: 'robin', ts: Date.now(), text: 'Agreed', revision: 1, mentions: [] }], drawer = t => { t.w.innerWidth = 390; t.A.toggleSidebar(true); };
  for (const [name, route, before] of [
    ['a control that stays', 'board', t => t.d.querySelector('.nav-item[title="Board"]').focus()], ['the phone sidebar', 'board', drawer],
    ['a list on the page', 'task/BIR-079', t => t.d.querySelector('.task-page .sel-btn').click()], ['the sidebar over the page', 'task/BIR-079', drawer],
    ['a form', 'task/BIR-079', t => t.A.openModal('block', 'BIR-079')], ['a question', 'task/BIR-079', t => t.A.confirm({ title: 'Delete BIR-079?', text: '', action: 'Delete', confirm() {} })],
  ]) {
    const t = bootApp({ route, actions: true, prepare: D => { D.tasks.find(item => item.id === 'BIR-079').comments = comments; } });
    before(t); assert(!t.d.activeElement.matches('body,h1'), name);
    t.w.location.hash = '#/task/BIR-079?comment=c1'; await waitFor(() => t.d.activeElement.dataset.comment === 'c1', `${name}: the address leads to the comment`);
    assert.equal(t.d.querySelector('.pop,.modal,.confirm-dialog,#app.side-open'), null, name);
  }
});

test('the answer about a file\'s task that comes after the person left leaves the page they went to', async () => {
  const answer = deferred(), t = bootApp({ route: 'file/v1', api: { attachment: () => answer.promise } }), loaded = t.bridge.loadCurrentRoute();
  t.A.nav('inbox'); answer.resolve({ id: 'v1', taskId: 'bir-079', name: 'plan.txt' });
  assert.deepEqual(await loaded, { stale: true }); assert.equal(t.w.location.hash, '#/inbox'); assert.equal(t.A.context().view, 'inbox');
});

test('an older name of the page that shows adds no step to Back', async () => {
  const id = '01a2a3e7-5290-7074-82fd-a9d1084b757c';
  for (const [page, older] of [['#/board/BIR', '#/board/p1'], ['#/board/BIR', '#/board'], ['#/task/BIR-079', `#/task/${id}`]]) {
    const t = bootApp({ route: 'roadmap/BIR', prepare: D => { D.tasks.find(item => item.id === 'BIR-079').internalId = id; } });
    if (page === '#/board/BIR') t.A.nav('board'); else t.A.openTask('BIR-079');
    assert.equal(t.w.location.hash, page);
    const entry = t.w.history.state.oneloopPlace;
    t.w.location.hash = older;
    await waitFor(() => t.w.location.hash === page && t.w.history.state.oneloopPlace === entry, `${older} went back onto the page's entry`);
    // So the address still follows a new prefix.
    renamed(t.D); t.A.refresh();
    assert.equal(t.w.location.hash, page.replace('board/BIR', 'board/NEW'), older);
    await back(t);
    assert.equal(t.w.location.hash, '#/roadmap/NEW', older); assert.equal(t.A.context().view, 'roadmap', older);
  }
});

test('a project that this tab doesn\'t know opens once the server finds it, and is not found only once the server says so', async () => {
  for (const [page, heading, answer] of [['board', 'Board', '.board'], ['roadmap', 'Roadmap', '.rm-canvas'], ['board', 'Board', 404], ['board', 'Board', 500]]) {
    const read = deferred(), t = bootApp({ route: 'inbox', reloadBootstrap: () => read.promise });
    const title = () => t.d.querySelector('.topbar h1').textContent, error = () => t.d.querySelector('.page-error h2')?.textContent;
    // The project got its prefix after this tab read the projects.
    t.w.location.hash = `#/${page}/NEW`;
    await waitFor(() => t.A.context().view === 'notfound', 'the page followed its address');
    const loaded = t.bridge.loadCurrentRoute().catch(failure => t.w.Recovery.handleRouteError(failure));
    assert.equal(error(), undefined, page); assert.equal(title(), heading);
    assert.equal(t.d.querySelector('.content [role="status"]').getAttribute('aria-label'), `Loading ${heading}`);
    if (typeof answer === 'string') { renamed(t.D); read.resolve({ stale: false }); } else read.reject(new t.w.TestApiError('no answer', { status: answer, code: 'failed' }));
    await loaded;
    assert.equal(t.w.location.hash, `#/${page}/NEW`); assert.equal(t.w.history.length, 2, 'one step for the address');
    if (typeof answer === 'string') { assert(t.d.querySelector(answer), page); assert.equal(t.A.context().projectId, 'p1', page); }
    else { assert.equal(error(), answer === 404 ? 'Page not found' : 'Could not load this page'); assert.equal(title(), answer === 404 ? 'Page not found' : heading); }
    // Another try leaves the error page while it is quick.
    if (answer === 500) { const again = assert.rejects(t.bridge.loadCurrentRoute()); assert.equal(error(), 'Could not load this page'); await again; }
  }
});

test('a task of a project that this tab doesn\'t know opens by its key or its ID, and one Back leaves it', async () => {
  const id = '01a2a3e7-5290-7074-82fd-a9d1084b757c';
  for (const name of ['BIR-079', id]) {
    let task; const project = {};
    const t = bootApp({
      route: 'board/ONE',
      prepare: D => {
        task = Object.assign(D.tasks.find(item => item.id === 'BIR-079'), { internalId: id }); D.tasks.length = 0;
        project.projects = D.projects.splice(0, 1);
        for (const list of ['tracks', 'epics', 'milestones']) project[list] = D[list].splice(0);
      },
      // The bootstrap for the task's address brings its project, with its counts.
      reads: { task: async () => { t.D.tasks.push(task); return { stale: false, task }; }, counts: () => assert.fail('the counts are there') },
      reloadBootstrap: async () => { for (const [list, items] of Object.entries(project)) t.D[list].push(...items); return { stale: false }; },
    });
    t.w.location.hash = `#/task/${name}`;
    await waitFor(() => t.A.context().view === 'notfound', 'the page followed its address'); await t.bridge.loadCurrentRoute();
    assert(t.d.querySelector('.task-page'), name);
    assert.equal(t.w.location.hash, '#/task/BIR-079'); assert.equal(t.w.history.length, 2);
    await back(t);
    assert.equal(t.w.location.hash, '#/board/ONE', name);
  }
});

test('the answer for a page that the person left is dropped, and a new prefix of its project is no leaving', async () => {
  for (const name of ['ONE', 'NEW']) {
    let scope; const t = bootApp({ route: 'board/BIR', reloadBootstrap: asked => { scope = asked; return new Promise(() => {}); } });
    t.w.location.hash = `#/board/${name}`;
    await waitFor(() => t.A.context().view === 'notfound' || t.A.context().projectId === 'p2', 'the page followed its address');
    t.bridge.loadCurrentRoute(); assert(scope.isCurrent(), name);
    if (name === 'ONE') {
      Object.assign(t.D.projects.find(project => project.id === 'p2'), { key: 'TWO', taskPrefix: 'TWO', earlierPrefixes: ['ONE'] }); t.A.refresh();
      assert.equal(t.w.location.hash, '#/board/TWO'); assert(scope.isCurrent(), 'renamed');
    }
    await back(t);
    assert(!scope.isCurrent(), name);
  }
});

test('a dialog that is open when its page arrives keeps what was typed in it', async () => {
  const read = deferred(), t = bootApp({ route: 'inbox', reloadBootstrap: () => read.promise });
  t.w.location.hash = '#/board/NEW';
  await waitFor(() => t.A.context().view === 'notfound', 'the page followed its address');
  const loaded = t.bridge.loadCurrentRoute();
  t.A.openModal('project');
  const name = t.d.querySelector('.modal [name="name"]'); name.value = 'Atlas';
  renamed(t.D); read.resolve({ stale: false }); await loaded;
  assert(name.isConnected); assert.equal(name.value, 'Atlas');
  t.A.closeOverlays();
  assert(t.d.querySelector('.board'));
});

test('an address that names a project you can\'t open says Page not found, with a way back to your Board', async () => {
  for (const route of ['board/missing', 'roadmap/p2', 'roadmap/ONE', 'settings/one']) {
    const t = bootApp({ route, prepare: D => { D.session.userId = 'robin'; }, reloadBootstrap: () => assert.fail('the first load has asked the server') });
    await t.bridge.loadCurrentRoute({ reuseBootstrap: true });
    assert.equal(t.d.querySelector('.page-error h2').textContent, 'Page not found', route);
    assert.equal(t.d.querySelector('.page-error [data-action="nav"]').textContent, 'Back to Board', route);
    assert.equal(t.w.location.hash, `#/${route}`, 'the address stays');
  }
});

test('a project switch is a history entry that keeps the page, and is remembered with the person who made it', () => {
  const t = bootApp({ route: 'roadmap/BIR' });
  t.A.selectProject('p2');
  assert.equal(t.w.location.hash, '#/roadmap/ONE'); assert.equal(t.w.history.length, 2);
  assert.deepEqual(JSON.parse(t.w.localStorage.getItem('oneloop.project')), { userId: 'taylorwu', projectId: 'p2' });
});

test('after a sign-out on purpose, the address keeps only the page, so the next person starts from their own project', () => {
  for (const [route, address] of [['board/p1?search=reader&track=t1', '#/board'], ['task/BIR-079', '#/board'], ['knowledge/p1/tree/guides', '#/knowledge']]) {
    const t = bootApp({ route });
    // Another tab signed out while this one had a dialog open.
    t.A.openModal('project');
    t.A.clearAddress();
    assert.equal(t.w.location.hash, address, route); assert.equal(t.w.history.length, 1, 'in place');
    // The next sign-in asks for no project of the person before, and the Board's search is empty.
    assert.equal(JSON.stringify(t.module('src/app/projection-reload.js').routeScope(t.w.location.hash, t.D.projects, t.A)), JSON.stringify({ view: address === '#/board' ? 'board' : 'metadata' }), route);
    assert.equal(t.A.context().board.search, ''); assert.equal(t.A.context().board.trackIds.length, 0);
    assert.equal(t.A.context().modal, null, 'the dialog does not open again for the next person');
  }
});

test('creating a project, or losing the one on screen, takes one history entry, so Back returns to the page before', async () => {
  const created = bootApp({ route: 'board/BIR', api: { command: async () => ({ entities: [{ entityType: 'project', id: 'p9', name: 'Atlas', taskPrefix: 'ATL', revision: 1 }], events: [] }) } });
  created.A.openModal('project');
  const form = created.d.querySelector('.modal form');
  form.querySelector('[name="name"]').value = 'Atlas'; form.querySelector('[name="key"]').value = 'ATL';
  created.A.saveProjectNew({ target: form, preventDefault() {} }); await settle();
  assert.equal(created.w.location.hash, '#/roadmap/ATL'); assert.equal(created.w.history.length, 2);
  assert.equal(created.d.querySelector('.modal'), null);
  await back(created);
  assert.equal(created.w.location.hash, '#/board/BIR');
  const lost = bootApp({ route: 'roadmap/ONE' });
  lost.D.projects.splice(lost.D.projects.findIndex(project => project.id === 'p2'), 1);
  lost.module('src/features/recovery/controller.js').leaveUnavailableProject(lost.D, lost.A, { projectId: 'p2', view: 'roadmap' }, 'oneloop');
  assert.equal(lost.w.location.hash, '#/board/BIR'); assert.equal(lost.w.history.length, 2);
  await back(lost);
  assert.equal(lost.w.location.hash, '#/roadmap/ONE');
});

test('switching projects from Page not found or Access denied opens that kind of page of the project, else its Board', async () => {
  // Robin is a member of p1 only, and no admin.
  for (const [route, address] of [['board/missing', '#/board/BIR'], ['roadmap/ONE', '#/roadmap/BIR'], ['settings/ONE', '#/board/BIR'], ['task/BIR-999', '#/board/BIR'], ['nonsense', '#/board/BIR']]) {
    const t = bootApp({ route, prepare: D => { D.session.userId = 'robin'; } });
    // A task's page says Page not found once its read does.
    if (route.startsWith('task/')) t.w.Recovery.handleRouteError(new t.w.TestApiError('Not found', { status: 404 }));
    assert(t.d.querySelector('.page-error'), route);
    await t.bridge.selectProject('p1');
    assert.equal(t.w.location.hash, address, route);
    assert.equal(t.d.querySelector('.page-error'), null, route);
    // A Roadmap reads its epics' task counts, which a bootstrap for another page lacks.
    assert.equal(t.reads.calls.some(([name]) => name === 'roadmap'), address.startsWith('#/roadmap'), route);
  }
});
