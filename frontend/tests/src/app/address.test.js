import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addressIn, lastSwitch, linkAddress, pageOf, projectAddress, projectIdOf, projectNameOf, readAddress, rememberSwitch, taskAddress, withProject,
} from '../../../src/app/address.js';
import { NO_ASSIGNEE } from '../../../src/data/board-filters.js';
import { useGlobals } from '../../support/helpers.cjs';

const UUID = '01a2a3e7-5290-7074-82fd-a9d1084b757c';
/** The first project was `OLD` before it became `WEB`. */
const projects = [{ id: UUID, key: 'WEB', earlierPrefixes: ['OLD'] }, { id: 'p2', key: 'APP', earlierPrefixes: [] }];
const unfiltered = { search: '', trackIds: [], epicIds: [], assigneeIds: [], blocked: false };

test('a Board address carries only the filters that are on, in a fixed order, and reads back the same', () => {
  const filters = { search: 'login page', trackIds: ['t2', 't1'], epicIds: ['e1'], assigneeIds: ['u2', NO_ASSIGNEE], blocked: true };
  const address = projectAddress('board', 'WEB', { filters });
  assert.equal(address, '#/board/WEB?search=login%20page&track=t1,t2&epic=e1&assignee=none,u2&blocked=1');
  assert.deepEqual(readAddress(address), { page: 'board', project: 'WEB', taskId: null, commentId: null, file: null, filters: { ...filters, trackIds: ['t1', 't2'], assigneeIds: [NO_ASSIGNEE, 'u2'] }, scale: null, epicId: null });
  assert.equal(projectAddress('board', 'WEB', { filters: unfiltered }), '#/board/WEB');
  assert.deepEqual(readAddress('#/board/WEB?search=a+b&track=t1,,t1&blocked=yes').filters, { ...unfiltered, search: 'a b', trackIds: ['t1'] });
});

test('each page reads its project, task or nothing from the address, and an address it can\'t read is not found', () => {
  const page = (hash) => { const { page: name, project, taskId } = readAddress(hash); return [name, project, taskId]; };
  assert.deepEqual([
    '#/roadmap/WEB', '#/settings/p%2F1', '#/knowledge/WEB/blob/guides/a.md?section=x', '#/inbox',
    '#/task/WEB-001', '#/task/web-001', '#/task/WEB-001?utm_source=mail', `#/task/${UUID}`,
    '', '#/', '#/board', '#/knowledge',
    '#/board/WEB/extra', '#/board/%E0%A4%A', '#/task/%E0%A4%A', '#/missing', '#/inbox/x', '#//task/WEB-001', '#/task/WEB-001/', '#/task/a%5Cb', '#/task/',
  ].map(page), [
    ['roadmap', 'WEB', null], ['settings', 'p/1', null], ['knowledge', 'WEB', null], ['inbox', null, null],
    ['task', null, 'WEB-001'], ['task', null, 'WEB-001'], ['task', null, 'WEB-001'], ['task', null, UUID],
    ['roadmap', null, null], ['roadmap', null, null], ['board', null, null], ['knowledge', null, null],
    ...Array(9).fill(['notfound', null, null]),
  ]);
  assert.equal(projectAddress('settings', 'p/1'), '#/settings/p%2F1');
});

test('a comment and an epic have addresses on their page, which a part it doesn\'t know never changes', () => {
  const names = (address) => { const { page, project, taskId, commentId, scale, epicId } = readAddress(address); return [page, taskId ?? project, commentId ?? scale, epicId]; };
  assert.equal(taskAddress('WEB-001'), '#/task/WEB-001');
  assert.equal(taskAddress('WEB-001', { commentId: 'c 1' }), '#/task/WEB-001?comment=c%201');
  assert.equal(projectAddress('roadmap', 'WEB', { epicId: 'e1' }), '#/roadmap/WEB?epic=e1');
  assert.equal(projectAddress('roadmap', 'WEB', { scale: 'weeks', epicId: 'e1' }), '#/roadmap/WEB?scale=weeks&epic=e1');
  assert.deepEqual(names('#/task/web-001?comment=c%201'), ['task', 'WEB-001', 'c 1', null]);
  assert.deepEqual(names('#/roadmap/WEB?scale=weeks&epic=e1'), ['roadmap', 'WEB', 'weeks', 'e1']);
  // The Board's epic is a filter, and an empty or unknown part names nothing.
  assert.deepEqual(names('#/board/WEB?epic=e1'), ['board', 'WEB', null, null]);
  assert.deepEqual(names('#/task/WEB-001?comment=&other=1'), ['task', 'WEB-001', null, null]);
  // No ID has a slash, and the server's own addresses can't carry one.
  for (const slash of ['%2F', '%5C']) {
    assert.deepEqual(names(`#/task/WEB-001?comment=c${slash}1`), ['task', 'WEB-001', null, null]);
    assert.deepEqual(names(`#/roadmap/WEB?epic=e${slash}1`), ['roadmap', 'WEB', null, null]);
  }
  for (const address of ['#/task/WEB-001?comment=c1', `#/roadmap/${UUID}?epic=e1`]) assert.equal(pageOf(address, projects), address.split('?')[0], 'the page stays');
});

test('a file has an address on its task\'s page by any name it can have, and one by its ID alone that shows a task page', () => {
  for (const name of ['plan.html', 'Q4 plan (2).html', 'a&b=c?d#e.md', 'план/ч.1\\2.pdf', '100%.txt']) {
    const address = taskAddress('WEB-001', { file: name });
    assert.equal(address, `#/task/WEB-001?file=${encodeURIComponent(name)}`); assert.equal(readAddress(address).file, name); assert.equal(pageOf(address, projects), '#/task/WEB-001');
  }
  const { page, taskId, file } = readAddress(`#/file/${UUID}`);
  assert.deepEqual([page, taskId, file], ['task', null, UUID]);
  assert.equal(readAddress('#/task/WEB-001?file=').file, null);
  for (const address of ['#/file', '#/file/', '#/file/a%2Fb', '#/file/a/b', '#/file/%E0%A4%A']) assert.equal(readAddress(address).page, 'notfound', address);
});

test('an address names a project by any prefix it has or had, in any letter case, or by its ID, and is the same page by each', () => {
  for (const name of ['WEB', 'web', 'OLD', 'old', UUID]) {
    assert.equal(projectIdOf(name, projects), UUID, name);
    assert.equal(pageOf(`#/knowledge/${name}/tree/guides?section=x`, projects), `#/knowledge/${UUID}/tree/guides`, name);
    assert.equal(withProject(`#/board/${name}?track=t1`, projectNameOf(UUID, projects)), '#/board/WEB?track=t1', name);
  }
  assert.equal(projectIdOf('NONE', projects), 'NONE', 'an unknown name stays, so its page is not found');
  assert.equal(projectNameOf('gone', projects), 'gone');
  for (const address of ['#/board', '#/inbox', '#/task/WEB-001', '#/web/WEB']) assert.equal(withProject(address, 'APP'), address, address);
});

test('an address without # names the page its path does, and one after # wins', () => {
  for (const [path, address] of [
    ['/task/WEB-001', '#/task/WEB-001'], ['/board/WEB?blocked=1', '#/board/WEB?blocked=1'], ['/knowledge/WEB/tree/a%20b', '#/knowledge/WEB/tree/a%20b'],
    ['/inbox', '#/inbox'], ['/task/WEB-001#top', '#/task/WEB-001'], ['/nonsense', '#/nonsense'],
    ['/x/y#/task/WEB-001', '#/task/WEB-001'], ['/board/APP#/board/WEB', '#/board/WEB'],
    // A web server reads extra slashes as one, or as none at the end.
    ['//task/WEB-001', '#/task/WEB-001'], ['/task/WEB-001/', '#/task/WEB-001'], ['/board/WEB/?blocked=1', '#/board/WEB?blocked=1'],
    ['/task/WEB-001?file=plan.html', '#/task/WEB-001?file=plan.html'], [`/file/${UUID}`, `#/file/${UUID}`],
    ['/', null], ['//', null], ['/index.html', null], ['/?oauth_return=%2Foauth%2Fauthorize%3Fx', null], ['/#top', null],
  ]) assert.equal(addressIn(new URL(`https://oneloop.test${path}`)), address, path);
});

test('a link to a page of this oneloop opens here, with or without #, and any other link leaves', (t) => {
  useGlobals(t, { location: new URL('https://oneloop.test/x#/board/WEB') });
  for (const [href, address] of [
    ['#/task/WEB-001', '#/task/WEB-001'], ['https://oneloop.test/#/board/WEB?blocked=1', '#/board/WEB?blocked=1'],
    ['https://oneloop.test/task/WEB-001', '#/task/WEB-001'], ['HTTPS://ONELOOP.TEST/board/WEB', '#/board/WEB'],
    ['https://oneloop.test/', null], ['https://oneloop.test/api/attachments/a1/download', null], ['https://oneloop.test/healthz', null],
    ['https://oneloop.test.example/task/WEB-001', null], ['http://oneloop.test/task/WEB-001', null], ['https://oneloop.test:8443/#/task/WEB-001', null],
    ['https://user@example.test/#/task/WEB-001', null], ['/task/WEB-001', null], ['board/WEB', null], ['mailto:a@oneloop.test', null], ['https://', null],
  ]) assert.equal(linkAddress(href), address, href);
});

test('this browser remembers the last switch with its person, only that person forgets it, and storage it may not use changes nothing', () => {
  const values = new Map(), storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
  assert.equal(lastSwitch(storage), null);
  rememberSwitch('u1', 'p2', storage);
  assert.deepEqual(lastSwitch(storage), { userId: 'u1', projectId: 'p2' });
  rememberSwitch('u2', null, storage);
  assert.deepEqual(lastSwitch(storage), { userId: 'u1', projectId: 'p2' });
  rememberSwitch('u1', null, storage);
  assert.equal(values.has('oneloop.project'), false);
  const blocked = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
  rememberSwitch('u1', 'p2', blocked);
  assert.equal(lastSwitch(blocked), null);
});
