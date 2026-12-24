import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { settle } from '../../../support/helpers.cjs';

const { JSDOM, importModule } = createRequire(import.meta.url)('../../../support/dom.cjs');

const handbook = () => ({
  state: 'ready', syncing: false, folder: 'docs', checkedAt: 1_700_000_000, skippedFiles: 0,
  files: [
    { path: 'README.md', size: 40, kind: 'markdown', updatedAt: 1_700_000_000, version: 'a1' },
    { path: 'guides/onboarding.md', size: 40, kind: 'markdown', updatedAt: 1_700_086_400, version: 'b2' },
    { path: 'guides/<img src=x onerror=alert(1)>.md', size: 4, kind: 'markdown', updatedAt: 1_699_000_000, version: 'c3' },
    { path: 'brand-kit.zip', size: 9, kind: null, updatedAt: 1_699_000_000, version: 'd4' },
  ],
});

/**
 * A Knowledge page in jsdom with a scripted API, command runner and app
 * shell. A recording stand-in draws text files; images, PDFs and the file
 * dialog are real.
 */
function fixture({ view = handbook(), admin = true, page = 'knowledge', route = 'knowledge' } = {}) {
  const dom = new JSDOM('<div id="app"><main id="main"></main></div><div id="overlay"></div>', { url: 'http://localhost/#/knowledge', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, d = w.document;
  w.TextDecoder = TextDecoder;
  w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  const state = { context: { view: page, projectId: 'p1', modal: null }, toasts: [], fieldErrors: [], confirmations: [], closed: 0, requests: [], textRequests: [], commands: [], markdown: [], html: [], paints: 0, ways: 0, view };
  const listeners = new Set();
  const api = {
    async request(path) {
      state.requests.push(path);
      if (path.includes('/knowledge/search')) return state.search ?? { files: [], documents: [], fileCount: 0, hitCount: 0 };
      return JSON.parse(JSON.stringify(state.view));
    },
  };
  const runtime = {
    api,
    data: { session: { userId: 'u1' }, users: [{ id: 'u1', admin }], projects: [{ id: 'p1', key: 'WEB', earlierPrefixes: ['OLD'] }] },
    commands: { async execute(operation, payload, options) { state.commands.push(structuredClone([operation, payload, options])); if (state.failCommand) throw state.failCommand; return { entities: [state.commandEntity ?? {}], events: [], replayed: false }; } },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  dom.stubs = { 'src/features/files/file-views.js': {
    markdownView(host, file, text, _truncated, context) { state.markdown.push({ file, text, context }); host.innerHTML = '<article class="markdown-body"><h1 id="md-handbook">Handbook</h1><h2 id="md-setup">Setup</h2></article>'; },
    textView(host, _file, text) { host.textContent = text; },
    htmlView(host, file, view) { state.html.push({ file, ...view }); host.textContent = 'html'; },
  } };
  const { installKnowledgeController } = importModule(dom, 'src/features/knowledge/controller.js');
  const app = {
    context: () => state.context,
    focusRests: () => d.activeElement === d.body,
    makeWay: () => { state.ways++; },
    replaceAddress: () => w.history.replaceState(null, '', controller.address()),
    namePage: () => { state.named = (state.named ?? 0) + 1; },
    refresh: () => paint(),
    toast: (...args) => state.toasts.push(args),
    closeOverlays: () => { state.closed++; state.context.modal = null; d.getElementById('overlay').replaceChildren(); },
    confirm: (options) => state.confirmations.push(options),
    fieldError: (_form, name, message) => state.fieldErrors.push([name, message]),
  };
  const controller = installKnowledgeController({
    runtime, getApp: () => app, documentObject: d, windowObject: w,
    setTimer: (callback) => { state.timer = callback; return 1; }, clearTimer: () => { state.timer = null; },
    fetchImpl: async (url,options) => { state.textRequests.push({url,options}); return { ok: true, arrayBuffer: async () => new TextEncoder().encode('# Handbook\n\n## Setup\n').buffer }; },
  });
  controller.route(route, 'p1');
  function paint() {
    state.paints++;
    controller.beforeRender();
    const main = d.getElementById('main');
    main.innerHTML = state.context.view === 'knowledge' ? controller.render(state.context.projectId) : controller.settingsHtml(state.context.projectId);
    controller.mount();
  }
  return { dom, w, d, state, controller, listeners, paint, api, runtime, app };
}

async function painted(t) { t.paint(); await settle(); await settle(); }

for(const kind of ['markdown','text'])test(`a live Knowledge ${kind} refresh marks the content fetch as background`,async()=>{
  const view={...handbook(),files:[{path:'README.md',kind,size:40,version:'first'}]};
  const t=fixture({view});await painted(t);
  assert.equal(t.state.textRequests.length,1);
  view.files[0].version='second';
  for(const listener of t.listeners)listener({type:'sse',kind:'activity.changed',entityType:'knowledge_source',projectId:'p1'});
  await settle();await settle();
  assert.equal(t.state.textRequests.length,2);
  const refreshed=t.state.textRequests[1];
  assert.equal(refreshed.url,'/api/projects/p1/knowledge/text?path=README.md');
  assert.equal(new Headers(refreshed.options.headers).get('X-Oneloop-Background'),'1');
});

test('a Knowledge file read names the person the page shows',async()=>{
  const t=fixture({view:{...handbook(),files:[{path:'README.md',kind:'text',size:40,version:'first'}]}});await painted(t);
  assert.equal(new Headers(t.state.textRequests[0].options.headers).get('X-Oneloop-User'),'u1');
});

test('reconnect refreshes visible Knowledge and invalidates other projects until their next visit',async()=>{
  const t=fixture();
  t.state.context.projectId='p2';t.controller.route('knowledge','p2');await painted(t);
  t.state.context.projectId='p1';t.controller.route('knowledge','p1');await painted(t);
  t.state.view={...handbook(),files:[{path:'new.zip',size:2,version:'new'}]};
  for(const listener of t.listeners)listener({type:'sse',kind:'reconcile'});
  for(const listener of t.listeners)listener({type:'bootstrap',projection:{view:'metadata'}});
  await painted(t);
  assert.match(t.d.querySelector('.knowledge-file-list').textContent,/new.zip/);
  assert.equal(t.state.requests.filter(path=>path==='/api/projects/p1/knowledge').length,2);
  assert.equal(t.state.requests.filter(path=>path==='/api/projects/p2/knowledge').length,1);
  t.state.context.projectId='p2';t.controller.route('knowledge','p2');await painted(t);
  assert.match(t.d.querySelector('.knowledge-file-list').textContent,/new.zip/);
  assert.equal(t.state.requests.filter(path=>path==='/api/projects/p2/knowledge').length,2);
});

test('mounting a stale project during its old Knowledge read fetches exactly one follow-up',async()=>{
  const t=fixture(),requests=[];let resolveOld,resolveLatest;
  t.api.request=path=>{
    requests.push(path);
    if(path==='/api/projects/p2/knowledge')return new Promise(resolve=>{if(!resolveOld)resolveOld=resolve;else resolveLatest=resolve;});
    return Promise.resolve(handbook());
  };
  const visit=projectId=>{t.state.context.projectId=projectId;t.controller.route('knowledge',projectId);t.paint();};
  visit('p2');visit('p1');await settle();
  for(const listener of t.listeners)listener({type:'sse',kind:'reconcile'});
  await settle();visit('p2');t.paint();t.paint();
  resolveOld({...handbook(),files:[{path:'old.zip',size:1,version:'old'}]});await settle();
  assert.equal(requests.filter(path=>path==='/api/projects/p2/knowledge').length,2);
  t.paint();t.paint();
  resolveLatest({...handbook(),files:[{path:'new.zip',size:2,version:'new'}]});await settle();await settle();
  assert.match(t.d.querySelector('.knowledge-file-list').textContent,/new.zip/);
  assert.doesNotMatch(t.d.querySelector('.knowledge-file-list').textContent,/old.zip/);
  await painted(t);assert.equal(requests.filter(path=>path==='/api/projects/p2/knowledge').length,2);
});

for(const failure of [false,true])test(`Knowledge coalesces hints during a read into one follow-up after ${failure?'failure':'success'}`,async()=>{
  const t=fixture();let resolve,reject,requests=0;
  t.api.request=()=>{requests++;return requests===1?new Promise((yes,no)=>{resolve=yes;reject=no;}):Promise.resolve({...handbook(),files:[{path:'new.zip',size:2,version:'new'}]});};
  t.paint();t.paint();assert.equal(requests,1,'repeated mounts share the first read');
  for(let i=0;i<3;i++)for(const listener of t.listeners)listener({type:'sse',kind:'activity.changed',entityType:'knowledge_source',projectId:'p1'});
  if(failure)reject(new Error('Read failed'));else resolve(handbook());
  await settle();await settle();
  assert.equal(requests,2);assert.match(t.d.querySelector('.knowledge-file-list').textContent,/new.zip/);
  await painted(t);assert.equal(requests,2,'ordinary mounts do not request another read');
});

test('a completed Knowledge connection leaves a replacement editor and route intact',async()=>{
  const t=fixture({page:'settings'});await painted(t);
  t.state.context.modal={type:'knowledge'};t.d.getElementById('overlay').innerHTML=t.controller.modalHtml();
  const form=t.d.querySelector('[data-knowledge-form]');form.elements.namedItem('url').value='https://git.example.test/docs.git';
  let release;t.runtime.commands.execute=()=>new Promise(resolve=>{release=resolve;});
  form.dispatchEvent(new t.w.Event('submit',{bubbles:true,cancelable:true}));assert(release);
  t.app.closeOverlays();t.state.context.modal={type:'task'};t.d.getElementById('overlay').innerHTML='<form><textarea>Next draft</textarea></form>';
  const input=t.d.querySelector('textarea');input.focus();input.setSelectionRange(1,3);const route=t.w.location.hash;
  release({entities:[],events:[]});await settle();await settle();
  assert.equal(t.d.querySelector('textarea'),input);assert.equal(input.value,'Next draft');assert.equal(t.d.activeElement,input);assert.equal(t.w.location.hash,route);assert.equal(t.state.closed,1);
});

test('a project without a source invites administrators to connect and members to ask', async () => {
  for (const admin of [true, false]) {
    const t = fixture({ admin, view: { state: 'unconnected', syncing: false, folder: null, checkedAt: null, skippedFiles: 0, files: [] } });
    await painted(t);
    assert.match(t.d.querySelector('.knowledge-empty h2').textContent, /A home for project knowledge/);
    const connect = t.d.querySelector('.knowledge-empty button');
    if (admin) assert.deepEqual([connect.dataset.action, JSON.parse(connect.dataset.args)], ['openModal', ['knowledge']]);
    else { assert.equal(connect, null); assert.match(t.d.querySelector('.knowledge-badge').textContent, /Ask an admin/); }
    assert.equal(t.d.querySelector('.knowledge-search'), null, 'no search without files');
  }
});

test('a folder lists folders first with their newest dates and renders its README with Knowledge links', async () => {
  const t = fixture();
  await painted(t);
  const rows = [...t.d.querySelectorAll('.knowledge-file-list tbody tr')].map((row) => [row.querySelector('a > span:last-child').textContent, row.querySelector('time').textContent]);
  assert.deepEqual(rows, [['guides', '2023-11-15'], ['brand-kit.zip', '2023-11-03'], ['README.md', '2023-11-14']]);
  assert.equal(t.d.querySelector('.knowledge-breadcrumb').textContent, 'docs');
  assert.equal(t.d.querySelector('.knowledge-item-count').textContent, '3 items');
  const [rendered] = t.state.markdown;
  assert.equal(rendered.file.sourceUrl, '/api/projects/p1/knowledge/text?path=README.md');
  assert.equal(rendered.file.downloadUrl, '/api/projects/p1/knowledge/download?path=README.md');
  assert.equal(rendered.context.resolveLink('guides/onboarding.md#first-day'), '#/knowledge/WEB/blob/guides/onboarding.md?section=first-day');
  assert.equal(rendered.context.resolveLink('../outside.md'), null);
  assert.equal(t.d.querySelector('[data-knowledge-action="copy-section"]').getAttribute('data-section'), 'setup');
  assert.equal(t.controller.topbar(), '<h1>Knowledge base</h1>');

  const root = fixture({ view: { ...handbook(), folder: '' } });
  await painted(root);
  assert.equal(root.d.querySelector('.knowledge-breadcrumb').textContent, 'Knowledge base', 'the repository root is named after the page');
});

test('file routes show one file, download-only formats and missing paths', async () => {
  const t = fixture({ route: 'knowledge/p1/blob/brand-kit.zip' });
  await painted(t);
  assert.equal(t.d.querySelector('.knowledge-file-title strong').textContent, 'brand-kit.zip');
  assert.equal(t.d.querySelector('[data-knowledge-action="full-view"]'), null, 'no full view for an unsupported format');
  assert.equal(t.d.querySelector('.knowledge-preview-actions a[download]').getAttribute('href'), '/api/projects/p1/knowledge/download?path=brand-kit.zip');
  assert.match(t.d.querySelector('.knowledge-preview-body').textContent, /not available for this format/);
  t.controller.route('knowledge/p1/blob/gone.md', 'p1');
  await painted(t);
  assert.match(t.d.querySelector('.knowledge-empty h2').textContent, /no longer here/);
});

test('a Knowledge address names its project by any prefix it has or had, or by its ID', () => {
  const { controller } = fixture();
  for (const name of ['WEB', 'old', 'p1']) assert.equal(controller.route(`knowledge/${name}/tree/guides`, null), 'p1', name);
  assert.equal(controller.route('knowledge', 'p1'), 'p1', 'one that names none shows the project on screen');
});

/** The file view while it shows, without one that is on its way out. */
const fullView = (t) => t.d.querySelector('.knowledge-full-view:not([data-motion-exiting]) .file-dialog');

test('full view opens a synced file in the file dialog with its path and date, until the page changes', async () => {
  const t = fixture({ route: 'knowledge/p1/blob/guides/onboarding.md' });
  await painted(t);
  t.d.querySelector('[data-knowledge-action="full-view"]').click();
  const dialog = fullView(t);
  const details = dialog.querySelector('.file-info dl').textContent;
  assert.match(details, /Path.*docs\/guides\/onboarding\.md/s);
  assert.match(details, /Updated.*2023-11-15/s);
  assert.doesNotMatch(details, /Uploaded by|Retention/, 'a synced file has no uploader or retention choice');
  assert.equal(dialog.querySelector('[data-file-download]').getAttribute('href'), '/api/projects/p1/knowledge/download?path=guides%2Fonboarding.md');
  assert(dialog.querySelector('.file-navigation').hidden);
  const { checkPreview } = importModule(t.dom, 'src/features/files/preview.js');
  checkPreview(); assert(fullView(t));
  t.state.context.view = 'board'; checkPreview(); assert.equal(fullView(t), null);
});

test('the full view of a file has an address, which opens it, comes with it and goes with it', async () => {
  const at = (path, full) => `#/knowledge/WEB/${path}${full ? '?view=full' : ''}`;
  for (const [route, path, name] of [['knowledge/p1/blob/guides/onboarding.md?view=full', 'blob/guides/onboarding.md', 'onboarding.md'], ['knowledge/p1/tree?view=full', 'tree', 'README.md']]) {
    const t = fixture({ route });
    t.paint(); assert.equal(fullView(t), null, 'the files are on their way');
    await settle(); await settle();
    assert.equal(fullView(t).querySelector('h2').textContent, name);
    assert.equal(t.w.location.hash, at(path, true)); assert.equal(fullView(t).querySelector('[data-file-tab]').getAttribute('href'), at(path, true));
    const { named } = t.state, content = () => fullView(t).querySelector('.file-preview-content'), shown = content();
    t.paint(); assert.equal(content(), shown, 'a refresh of the page leaves it as it is'); assert.equal(t.state.textRequests.length, 0, 'the page behind it loads no copy of its own');
    fullView(t).querySelector('[data-file-close]').click(); await settle();
    assert.equal(fullView(t), null); assert.equal(t.w.location.hash, at(path)); assert(t.state.named > named, 'the tab follows'); assert.equal(t.state.markdown.length, 1);
    t.paint(); assert.equal(fullView(t), null);
    t.d.querySelector('[data-knowledge-action="full-view"]').click(); assert(fullView(t)); assert.equal(t.w.location.hash, at(path, true));
    assert.equal(t.state.ways, 2, 'each time, what was open on the page makes way');
  }
});

test('a link followed in a full view shows its target on the page, and the address of another full view opens that one', async () => {
  const t = fixture({ route: 'knowledge/p1/blob/guides/onboarding.md?view=full' }); await painted(t); assert(fullView(t));
  const go = async (route) => { t.controller.route(route, 'p1'); importModule(t.dom, 'src/features/files/preview.js').checkPreview(); t.paint(); await settle(); };
  await go('knowledge/p1/blob/README.md');
  assert.equal(fullView(t), null); assert.equal(t.d.querySelector('.knowledge-file-title strong').textContent, 'README.md'); assert.equal(t.state.markdown.length, 1);
  for (const [route, name] of [['blob/guides/onboarding.md', 'onboarding.md'], ['blob/README.md', 'README.md'], ['blob/guides/onboarding.md', 'onboarding.md']]) {
    await go(`knowledge/p1/${route}?view=full`); assert.equal(fullView(t).querySelector('h2').textContent, name); assert.equal(t.d.querySelectorAll('.file-overlay:not([data-motion-exiting])').length, 1);
  }
});

test('the address keeps its section while the file fills the window and after it, and the page goes there once', async () => {
  const t = fixture({ route: 'knowledge/p1/blob/README.md?section=setup' }), page = '#/knowledge/WEB/blob/README.md';
  let reveals = 0; t.w.Element.prototype.scrollTo = () => { reveals++; };
  await painted(t); assert.equal(reveals, 1);
  t.d.querySelector('[data-knowledge-action="full-view"]').click(); assert.equal(t.w.location.hash, `${page}?view=full&section=setup`);
  fullView(t).querySelector('[data-file-close]').click(); assert.equal(t.w.location.hash, `${page}?section=setup`);
  t.paint(); await settle(); assert.equal(reveals, 1, 'a refresh leaves the reader where they are');
});

test('a file that fills the window stays while a sync changes the page behind it', async () => {
  const t = fixture({ route: 'knowledge/p1/blob/guides/onboarding.md?view=full' }); await painted(t);
  const content = fullView(t).querySelector('.file-preview-content'), { hash } = t.w.location;
  t.state.view = { ...handbook(), files: handbook().files.map((file) => ({ ...file, updatedAt: file.updatedAt + 86_400, version: `${file.version}-2` })) };
  for (const listener of t.listeners) listener({ type: 'sse', kind: 'activity.changed', entityType: 'knowledge_source', projectId: 'p1' });
  const { paints } = t.state; await settle(); await settle(); assert(t.state.paints > paints);
  importModule(t.dom, 'src/features/files/preview.js').checkPreview();
  assert.equal(fullView(t)?.querySelector('.file-preview-content'), content); assert.equal(t.w.location.hash, hash);
});

test('a full view that can\'t show leaves the page, and one that comes late leaves someone at what they went on to meanwhile', async () => {
  const archive = fixture({ route: 'knowledge/p1/blob/brand-kit.zip?view=full' });
  await painted(archive); assert.equal(fullView(archive), null); assert.match(archive.d.querySelector('.knowledge-preview-body').textContent, /not available for this format/);

  const late = fixture({ route: 'knowledge/p1/blob/guides/onboarding.md?view=full' });
  const field = late.d.body.appendChild(late.d.createElement('input'));
  late.paint(); field.focus(); await settle(); await settle(); assert.equal(late.d.activeElement, field);
  assert.equal(fullView(late), null); assert.equal(late.w.location.hash, '#/knowledge/WEB/blob/guides/onboarding.md');
});

test('search shows escaped names and sections, and Escape restores the page', async () => {
  const t = fixture();
  await painted(t);
  t.state.search = {
    files: [{ path: 'guides/<img src=x onerror=alert(1)>.md', folder: false }],
    documents: [{ path: 'guides/onboarding.md', total: 1, hits: [{ heading: 'First day', section: 'first-day-1', snippet: 'Meet the <team> on the first day.' }] }],
    fileCount: 1, hitCount: 1, partial: true,
  };
  const input = t.d.querySelector('[data-knowledge-search]');
  input.focus();
  input.value = 'first';
  input.dispatchEvent(new t.w.Event('input', { bubbles: true }));
  t.state.timer();
  await settle();
  assert.ok(t.state.requests.some((path) => path === '/api/projects/p1/knowledge/search?q=first'));
  const finder = t.d.querySelector('.knowledge-finder');
  assert.equal(finder.querySelectorAll('img').length, 0, 'names are text');
  assert.deepEqual([...finder.querySelectorAll('.knowledge-scope button')].map((tab) => tab.textContent), ['All2', 'Files1', 'Content1']);
  const section = finder.querySelector('.knowledge-hit--text');
  assert.equal(section.getAttribute('href'), '#/knowledge/WEB/blob/guides/onboarding.md?section=first-day-1');
  assert.equal(section.querySelector('mark').textContent, 'First');
  assert.match(section.querySelector('.knowledge-hit-snippet').innerHTML, /&lt;team&gt;/);
  assert.match(finder.textContent, /Some files are searched by name only/);
  input.dispatchEvent(new t.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await settle();
  assert.equal(t.d.querySelector('.knowledge-finder'), null);
  assert.ok(t.d.querySelector('.knowledge-file-list'));
});

test('a failed sync keeps the files under a banner, and only administrators retry', async () => {
  for (const admin of [true, false]) {
    const t = fixture({ admin, view: { ...handbook(), state: 'failed' } });
    await painted(t);
    const banner = t.d.querySelector('.knowledge-banner');
    assert.match(banner.textContent, /Knowledge may be out of date/);
    assert.ok(t.d.querySelector('.knowledge-file-list'));
    const retry = banner.querySelector('[data-knowledge-action="retry"]');
    assert.equal(!!retry, admin);
    if (!admin) continue;
    retry.click();
    await settle();
    assert.deepEqual(t.state.commands[0].slice(0, 2), ['knowledge.sync', { projectId: 'p1' }]);
  }
});

test('Settings reports the repository, its sync state and an actionable failure', async () => {
  const source = { repository: 'git.example.test/team/docs', url: 'https://git.example.test/team/docs.git', branch: 'main', folder: '', state: 'failed', syncing: false, checkedAt: 1_700_000_000, errorCode: 'auth_failed', hasToken: true, revision: 3 };
  const t = fixture({ page: 'settings', view: { ...handbook(), state: 'failed', source } });
  await painted(t);
  const row = t.d.querySelector('.knowledge-source-row');
  assert.equal(row.querySelector('b').textContent, 'git.example.test/team/docs');
  assert.equal(row.querySelector('.mono').textContent, 'main · /');
  assert.match(row.querySelector('.knowledge-source-status').textContent, /^Sync failed · last synced 2023-11-14 22:13$/);
  assert.match(row.querySelector('.knowledge-source-error').textContent, /refused the access token/);
  t.state.view = { ...t.state.view, state: 'ready', syncing: true, source: { ...source, state: 'ready', syncing: true, errorCode: null } };
  t.listeners.forEach((listener) => listener({ type: 'sse', kind: 'activity.changed', entityType: 'knowledge_source', projectId: 'p1' }));
  await settle(); await settle();
  assert.match(t.d.querySelector('.knowledge-source-status').textContent, /Syncing…/);
  assert.ok(t.state.timer, 'a running sync is polled');
});

test('the connection dialog sends the access the URL needs and keeps a saved token unless told otherwise', async () => {
  const t = fixture({ page: 'settings', view: { state: 'unconnected', syncing: false, folder: null, checkedAt: null, skippedFiles: 0, files: [] } });
  await painted(t);
  const open = () => { t.state.context.modal = { type: 'knowledge' }; t.d.getElementById('overlay').innerHTML = `<div class="modal">${t.controller.modalHtml()}</div>`; return t.d.querySelector('form[data-knowledge-form]'); };
  const submit = async (form) => { form.dispatchEvent(new t.w.Event('submit', { bubbles: true, cancelable: true })); await settle(); };
  let form = open();
  assert.equal(form.querySelector('h2, [type=submit]').textContent, 'Connect');
  form.elements.url.value = 'http://git.example.test/docs.git';
  await submit(form);
  assert.deepEqual(t.state.fieldErrors.at(-1), ['url', 'Enter an HTTPS or SSH Git URL.']);
  form.elements.url.value = 'https://git.example.test/docs.git';
  form.elements.token.value = 'secret-token';
  await submit(form);
  assert.deepEqual(t.state.commands.at(-1), ['knowledge.connect', { projectId: 'p1', url: 'https://git.example.test/docs.git', branch: 'main', folder: 'docs', token: 'secret-token' }, {}]);
  assert.equal(t.state.closed, 1);
  assert.equal(t.w.location.hash, '#/knowledge/WEB/tree');

  t.state.view = { ...handbook(), source: { url: 'https://git.example.test/docs.git', repository: 'git.example.test/docs', branch: 'main', folder: 'docs', state: 'ready', hasToken: true, deployKey: null, revision: 4 } };
  t.state.context.view = 'settings';
  await painted(t);
  form = open();
  assert.match(form.querySelector('.knowledge-secret').textContent, /Token saved/);
  await submit(form);
  assert.equal(t.state.commands.length, 1, 'an unchanged form saves nothing');
  form = open();
  form.querySelector('[data-state="remove"]').click();
  assert.match(form.querySelector('[data-token-label]').textContent, /Token will be removed/);
  await submit(form);
  assert.deepEqual(t.state.commands.at(-1), ['knowledge.update', { projectId: 'p1', url: 'https://git.example.test/docs.git', branch: 'main', folder: 'docs', tokenAction: 'remove' }, { expectedRevision: 4 }]);
  form = open();
  form.querySelector('[data-state="replace"]').click();
  await submit(form);
  assert.deepEqual(t.state.fieldErrors.at(-1), ['token', 'Enter the new token.']);

  t.state.commandEntity = { publicKey: 'ssh-ed25519 AAAA oneloop' };
  form = open();
  form.elements.url.value = 'git@git.example.test:team/docs.git';
  form.elements.url.dispatchEvent(new t.w.Event('input', { bubbles: true }));
  form.elements.url.dispatchEvent(new t.w.Event('input', { bubbles: true }));
  await settle();
  assert.equal(form.querySelector('[data-access="https"]').hidden, true);
  assert.equal(form.querySelector('[data-access="ssh"]').hidden, false);
  assert.equal(form.querySelector('#knowledge-key').value, 'ssh-ed25519 AAAA oneloop');
  assert.equal(t.state.commands.filter(([operation]) => operation === 'knowledge.deploy-key.create').length, 1);
});

test('a public repository saves without a token, and a saved token never follows the URL to another host', async () => {
  const source = { url: 'https://git.example.test/docs.git', repository: 'git.example.test/docs', branch: 'main', folder: 'docs', state: 'ready', hasToken: false, deployKey: null, revision: 2 };
  const t = fixture({ page: 'settings', view: { ...handbook(), source } });
  await painted(t);
  const open = () => { t.state.context.modal = { type: 'knowledge' }; t.d.getElementById('overlay').innerHTML = `<div class="modal">${t.controller.modalHtml()}</div>`; return t.d.querySelector('form[data-knowledge-form]'); };
  const submit = async (form) => { form.dispatchEvent(new t.w.Event('submit', { bubbles: true, cancelable: true })); await settle(); };
  let form = open();
  await submit(form);
  assert.equal(t.state.commands.length, 0, 'an unchanged public connection saves nothing');
  form = open();
  form.elements.branch.value = 'release';
  await submit(form);
  assert.deepEqual(t.state.commands.at(-1), ['knowledge.update', { projectId: 'p1', url: 'https://git.example.test/docs.git', branch: 'release', folder: 'docs', tokenAction: 'keep' }, { expectedRevision: 2 }]);

  t.state.view = { ...handbook(), source: { ...source, hasToken: true, revision: 3 } };
  await painted(t);
  form = open();
  form.elements.url.value = 'https://git.example.test/team/handbook.git';
  await submit(form);
  assert.deepEqual(t.state.commands.at(-1)[1], { projectId: 'p1', url: 'https://git.example.test/team/handbook.git', branch: 'main', folder: 'docs', tokenAction: 'keep' }, 'the same host keeps the token');
  const sent = t.state.commands.length;
  form = open();
  form.elements.url.value = 'https://git.other.test/docs.git';
  await submit(form);
  assert.equal(t.state.commands.length, sent, 'nothing is sent with the old token');
  assert.deepEqual(t.state.fieldErrors.at(-1), ['token', 'The saved token is for the previous host. Enter a new token or remove it.']);
  assert.equal(form.elements.tokenAction.value, 'replace');
  assert.equal(form.querySelector('.knowledge-secret-edit').hidden, false);
  form.elements.token.value = 'other-token';
  await submit(form);
  assert.deepEqual(t.state.commands.at(-1)[1], { projectId: 'p1', url: 'https://git.other.test/docs.git', branch: 'main', folder: 'docs', tokenAction: 'replace', token: 'other-token' });
});

test('a reload while the dialog is open keeps what the administrator typed', async () => {
  const source = { url: 'https://git.example.test/docs.git', repository: 'git.example.test/docs', branch: 'main', folder: 'docs', state: 'ready', hasToken: false, deployKey: null, revision: 2 };
  const t = fixture({ page: 'settings', view: { ...handbook(), source } });
  await painted(t);
  t.state.context.modal = { type: 'knowledge' };
  t.d.getElementById('overlay').innerHTML = `<div class="modal">${t.controller.modalHtml()}</div>`;
  const form = t.d.querySelector('form[data-knowledge-form]');
  form.elements.url.value = 'git@git.example.test:team/docs.git';
  form.elements.branch.value = 'release';
  const row = t.d.querySelector('.knowledge-source-row');
  t.state.view = { ...t.state.view, source: { ...source, deployKey: 'ssh-ed25519 AAAA oneloop' } };
  t.listeners.forEach((listener) => listener({ type: 'sse', kind: 'activity.changed', entityType: 'knowledge_source', projectId: 'p1' }));
  await settle(); await settle();
  assert.equal(t.d.querySelector('form[data-knowledge-form]'), form, 'the dialog is not rebuilt');
  assert.equal(form.elements.branch.value, 'release');
  assert.equal(form.querySelector('#knowledge-key').value, 'ssh-ed25519 AAAA oneloop');
  assert.equal(t.d.querySelector('.knowledge-source-row'), row, 'the page waits until the dialog closes');
  t.state.context.modal = null;
  t.listeners.forEach((listener) => listener({ type: 'sse', kind: 'activity.changed', entityType: 'knowledge_source', projectId: 'p1' }));
  await settle(); await settle();
  assert.notEqual(t.d.querySelector('.knowledge-source-row'), row, 'the next read repaints the page');
});

test('server validation errors point at the field that needs a change', async () => {
  const t = fixture({ page: 'settings', view: { state: 'unconnected', syncing: false, folder: null, checkedAt: null, skippedFiles: 0, files: [] } });
  await painted(t);
  t.d.getElementById('overlay').innerHTML = `<div class="modal">${t.controller.modalHtml()}</div>`;
  const form = t.d.querySelector('form[data-knowledge-form]');
  form.elements.url.value = 'https://bot@git.example.test/docs.git';
  form.elements.branch.value = 'main';
  t.state.failCommand = Object.assign(new Error('invalid url'), { code: 'validation_failed', status: 400, details: { field: 'url', message: 'must not contain a password; use the access token field' } });
  form.dispatchEvent(new t.w.Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  assert.deepEqual(t.state.fieldErrors.at(-1), ['url', 'Put the password in Access token, not in the URL.']);
  assert.equal(t.state.closed, 0);
});

test('unchanged content keeps its rendered workspace when the app renders again', async () => {
  const t = fixture();
  await painted(t);
  const before = t.d.querySelector('.knowledge-workspace');
  await painted(t);
  assert.equal(t.d.querySelector('.knowledge-workspace'), before);
  assert.equal(t.state.markdown.length, 1, 'the README is not rendered twice');
  t.controller.route('knowledge/p1/tree/guides', 'p1');
  await painted(t);
  assert.notEqual(t.d.querySelector('.knowledge-workspace'), before);
});

test('a link to a section of the file on screen scrolls to it, and later redraws leave the scroll alone', async () => {
  const t = fixture({ route: 'knowledge/p1/blob/README.md' }), scrolls = [];
  t.w.Element.prototype.scrollTo = function (options) { scrolls.push(options); };
  await painted(t);
  t.controller.route('knowledge/p1/blob/README.md?section=setup', 'p1');
  await painted(t);
  assert.equal(t.state.markdown.length, 1, 'the file is not rendered again'); assert.equal(scrolls.length, 1);
  await painted(t);
  assert.equal(scrolls.length, 1);
});

test('a refresh that only moves the sync time keeps the reader, its preview and scroll position', async () => {
  const t = fixture({ route: 'knowledge/p1/blob/guides/onboarding.md' });
  await painted(t);
  const workspace = t.d.querySelector('.knowledge-workspace');
  t.d.querySelector('.knowledge-reader').scrollTop = 500;
  t.state.view = { ...handbook(), checkedAt: handbook().checkedAt + 60 };
  t.d.dispatchEvent(new t.w.Event('visibilitychange'));
  await settle(); await settle();
  assert.equal(t.state.requests.filter((path) => path === '/api/projects/p1/knowledge').length, 2, 'the view was read again');
  assert.equal(t.d.querySelector('.knowledge-workspace'), workspace);
  assert.equal(t.d.querySelector('.knowledge-reader').scrollTop, 500);
  assert.equal(t.state.markdown.length, 1, 'the file is not rendered again');
  // Moving the workspace in the document would start an HTML page in it anew.
  assert.equal(t.state.paints, 2, 'the page is not drawn again');

  t.state.view = handbook();
  t.state.view.files[1].version = 'b3';
  t.d.dispatchEvent(new t.w.Event('visibilitychange'));
  await settle(); await settle();
  assert.notEqual(t.d.querySelector('.knowledge-workspace'), workspace, 'a new version renders again');
  assert.equal(t.state.markdown.length, 2);
});

test('an HTML file shows at once, and its source is read when it asks', async () => {
  const t = fixture({ view: { ...handbook(), files: [{ path: 'guide.html', size: 40, kind: 'html', version: 'a1' }] }, route: 'knowledge/p1/blob/guide.html' });
  await painted(t);
  const [{ file, readSource, notify }] = t.state.html;
  assert.equal(file.htmlPreviewUrl, '/api/projects/p1/knowledge/preview/html?path=guide.html'); assert.equal(t.state.textRequests.length, 0);
  assert.equal(await readSource(false), '# Handbook\n\n## Setup\n'); await readSource(false); assert.equal(t.state.textRequests.length, 1);
  await readSource(true); assert.equal(t.state.textRequests.length, 2, 'a reload can bring a newer version');
  notify('This link leads to another file, so it didn’t open.'); assert.deepEqual(t.state.toasts, [['This link leads to another file, so it didn’t open.', 'info']]);
});
