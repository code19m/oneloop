// views/app.js: the Knowledge page's place in the shell. The page itself is
// src/features/knowledge/controller.js; a recording stand-in takes its place
// here, except where the shell and the real page must work together.
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootApp, deferred, settle, waitFor } = require('../../support/dom.cjs');

/** Boot with a stand-in Knowledge controller that records the shell's calls. */
function boot(route, { admin = true } = {}) {
  const calls = [];
  let shown = null;
  const t = bootApp({
    route,
    prepare: (D, w) => {
      D.users.find((user) => user.id === D.session.userId).admin = admin;
      w.OneloopKnowledge = {
        route: (value, projectId) => { calls.push(['route', value, projectId]); return shown = value.split('/')[1] || projectId; },
        address: () => `#/knowledge/${shown}/tree`,
        render: (projectId) => { calls.push(['render', projectId]); return `<div class="knowledge-workspace" data-project="${projectId}">Knowledge page</div>`; },
        topbar: () => '<h1>Knowledge base</h1>',
        beforeRender: () => calls.push(['beforeRender']),
        mount: () => calls.push(['mount']),
        settingsHtml: (projectId) => `<div class="section" id="knowledge-settings">Knowledge base ${projectId}</div>`,
        modalHtml: () => '<h2>Connect repository</h2><form data-knowledge-form></form>',
      };
    },
  });
  return { ...t, calls };
}

test('every member can open Knowledge from the sidebar, which routes, renders and mounts it', () => {
  for (const admin of [true, false]) {
    const t = boot('board', { admin });
    const item = [...t.d.querySelectorAll('.nav-item')].find((button) => button.textContent.includes('Knowledge'));
    assert.equal(item?.querySelector('.lbl').textContent, 'Knowledge', 'the sidebar keeps the short name');
    t.A.nav('knowledge');
    assert.equal(t.w.location.hash, '#/knowledge/BIR/tree');
    assert.deepEqual(t.calls.find(([name]) => name === 'route'), ['route', 'knowledge', 'p1']);
    assert.equal(t.d.querySelector('main .knowledge-workspace').dataset.project, 'p1');
    assert.equal(t.d.querySelector('.topbar h1').textContent, 'Knowledge base');
    assert.equal(t.d.title, 'Knowledge base · Birch Grove · oneloop');
    assert.equal(t.d.querySelector('.nav-item.on').getAttribute('aria-current'), 'page');
    assert.ok(t.calls.findIndex(([name]) => name === 'beforeRender') < t.calls.findLastIndex(([name]) => name === 'mount'));
  }
});

test('a Knowledge link names its project; an unknown project is not found', () => {
  const t = boot('knowledge/p2/tree/guides');
  assert.equal(t.d.querySelector('main .knowledge-workspace').dataset.project, 'p2');
  assert.match(t.d.querySelector('.switcher-btn').textContent, /oneloop/);
  t.w.location.hash = '#/knowledge/missing/tree';
  t.w.dispatchEvent(new t.w.HashChangeEvent('hashchange', { oldURL: 'http://localhost/#/knowledge/p2/tree/guides', newURL: t.w.location.href }));
  assert.match(t.d.querySelector('.page-error h2').textContent, /Page not found/);
});

test('a file that Search opens on the Knowledge page takes focus to its heading', async () => {
  const t = boot('knowledge/BIR/tree');
  t.d.querySelector('.sidebar-brand [aria-label="Search"]').focus();
  await t.bridge.followLink('#/knowledge/BIR/blob/guide.md');
  await waitFor(() => t.calls.some(([name, value]) => name === 'route' && value.endsWith('guide.md')), 'the file opens');
  assert.equal(t.d.activeElement, t.d.querySelector('.topbar h1'));
});

test('switching projects keeps the Knowledge page and starts at its top folder, also from a Knowledge page not found', () => {
  for (const route of ['knowledge/p1/tree/guides', 'knowledge/missing/blob/guide.md']) {
    const t = boot(route);
    t.A.selectProject('p2');
    assert.equal(t.w.location.hash, '#/knowledge/ONE/tree', route);
    assert.deepEqual(t.calls.filter(([name]) => name === 'route').at(-1), ['route', 'knowledge', 'p2']);
    assert.equal(t.d.querySelector('main .knowledge-workspace').dataset.project, 'p2');
  }
});

test('only administrators see the Knowledge base settings and its connection dialog', () => {
  const t = boot('settings');
  assert.match(t.d.querySelector('#knowledge-settings').textContent, /Knowledge base p1/);
  const sections = [...t.d.querySelectorAll('.settings .section h2')].map((heading) => heading.textContent.trim());
  assert.ok(sections.indexOf('Danger zone') > sections.findIndex((text) => text.startsWith('Project access')));
  t.A.openModal('knowledge');
  assert.equal(t.d.querySelector('.modal #modal-title').textContent, 'Connect repository');
  t.A.closeOverlays();
  const member = boot('knowledge', { admin: false });
  member.A.openModal('knowledge');
  assert.equal(member.d.querySelector('.modal'), null);
});

/** Boot with the real Knowledge page, whose server answers what `read` gives. `change` sends it a live change. */
function withKnowledge(route, read) {
  const listeners = new Set();
  const t = bootApp({ route, prepare: (D, w, module) => {
    module('src/features/knowledge/controller.js').installKnowledgeController({
      runtime: { api: { request: async () => JSON.parse(JSON.stringify(await read())) }, data: w.DATA, commands: {}, subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); } },
      getApp: () => w.App, documentObject: w.document, windowObject: w, setTimer: () => 0, clearTimer: () => {},
    });
  } });
  return { ...t, change() { for (const listener of listeners) listener({ type: 'sse', kind: 'activity.changed', entityType: 'knowledge_source', projectId: 'p1' }); } };
}

/** A synced knowledge base that holds the pictures `paths`. */
const pictures = (...paths) => ({ state: 'ready', syncing: false, folder: 'docs', checkedAt: 1_700_000_000, skippedFiles: 0, files: paths.map((path) => ({ path, size: 9, kind: 'image', updatedAt: 1_700_000_000, version: 'd4' })) });

test('a file in full view names the tab and has the address, until it closes', async () => {
  const t = withKnowledge('knowledge/BIR/blob/logo.png?view=full', () => pictures('logo.png'));
  const shown = () => [t.w.location.hash, t.d.title, !!t.d.querySelector('.file-overlay:not([data-motion-exiting])')], address = '#/knowledge/BIR/blob/logo.png', page = 'Knowledge base · Birch Grove · oneloop';
  await waitFor(() => t.d.querySelector('.file-overlay'), 'the file opens');
  assert.deepEqual(shown(), [`${address}?view=full`, `logo.png · ${page}`, true]);
  t.d.querySelector('[data-file-close]').click(); assert.deepEqual(shown(), [address, page, false]); assert.equal(t.d.activeElement, t.d.querySelector('.topbar h1'), 'nothing on the page opened it');
  t.d.querySelector('[data-knowledge-action="full-view"]').click(); assert.deepEqual(shown(), [`${address}?view=full`, `logo.png · ${page}`, true]);
  t.A.nav('board'); assert.deepEqual(shown(), ['#/board/BIR', 'Board · Birch Grove · oneloop', false]);
  assert.equal(t.w.history.length, 2);
});

test('a file that comes late fills the window, also after a click on an empty place of the page or on Try again', async () => {
  const address = '#/knowledge/BIR/blob/logo.png?view=full', opens = async (t) => { await waitFor(() => t.d.querySelector('.file-overlay'), 'the file opens'); assert.equal(t.w.location.hash, address); };
  const answer = deferred(), slow = withKnowledge(address.slice(2), () => answer.promise);
  slow.d.querySelector('.knowledge-reader').focus(); answer.resolve(pictures('logo.png')); await opens(slow);

  let fails = true;
  const failed = withKnowledge(address.slice(2), () => { if (fails) throw new Error('No answer'); return pictures('logo.png'); }), again = () => failed.d.querySelector('[data-knowledge-action="reload"]');
  await waitFor(again, 'the page says that it failed'); again().focus(); fails = false; again().click(); await opens(failed);
});

test('a file that takes the place of another one leaves the focus on the page\'s heading', async () => {
  const t = withKnowledge('knowledge/BIR/blob/a.png', () => pictures('a.png', 'b.png')), button = () => t.d.querySelector('[data-knowledge-action="full-view"]');
  await waitFor(button, 'the file shows');
  for (const [name, start] of [['b.png', () => button().focus()], ['a.png', () => button().click()]]) {
    start(); assert(!t.d.activeElement.matches('body,h1')); t.w.location.hash = `#/knowledge/BIR/blob/${name}`;
    await waitFor(() => t.d.querySelector('.knowledge-file-title strong').textContent === name, `${name} shows`);
    assert.equal(t.d.querySelector('.file-overlay:not([data-motion-exiting])'), null); assert.equal(t.d.activeElement, t.d.querySelector('.topbar h1'), name);
  }
});

test('a Knowledge read that arrives under a dialog repaints the page when the dialog closes', async () => {
  const source = { repository: 'team/docs', url: 'https://git.example.com/team/docs.git', branch: 'main', folder: 'docs', state: 'pending', syncing: true, hasToken: false, revision: 1 };
  let knowledge = { state: 'pending', syncing: true, folder: 'docs', checkedAt: null, skippedFiles: 0, files: [], source };
  const t = withKnowledge('knowledge', () => knowledge);
  await settle(); await settle();
  assert.match(t.d.querySelector('#main').textContent, /Bringing your knowledge together/);
  t.A.openModal('knowledge');
  const branch = t.d.querySelector('.modal [name="branch"]'); branch.value = 'release';
  // The sync finishes while the dialog is open.
  knowledge = { ...knowledge, state: 'ready', syncing: false, checkedAt: 1_700_000_000, source: { ...source, state: 'ready', syncing: false }, files: [{ path: 'brand-kit.zip', size: 9, kind: null, updatedAt: 1_700_000_000, version: 'd4' }] };
  t.change();
  await settle(); await settle();
  assert.equal(t.d.querySelector('.modal [name="branch"]'), branch); assert.equal(branch.value, 'release');
  t.A.closeOverlays();
  assert.equal(t.d.querySelector('.modal'), null);
  assert.match(t.d.querySelector('#main').textContent, /brand-kit\.zip/);
});
