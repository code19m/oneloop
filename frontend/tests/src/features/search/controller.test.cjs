// src/features/search/controller.js: the Search window over the app, with a scripted server.
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiError } = require('../../../../src/data/api-client.js');
const { bootApp, settle } = require('../../../support/dom.cjs');

const HIT = { type: 'task', key: null, title: 'Card limits', status: 'planning', projectId: 'p1', foundIn: 'title', excerpt: null, commentId: null, author: null };
/** Tasks BIR-1 to BIR-`count`, from `from`, as the server's group of them. */
const tasks = (count, { from = 1, total = count, nextCursor = null } = {}) =>
  ({ words: ['card'], items: Array.from({ length: count }, (_, index) => ({ ...HIT, id: `u${from + index}`, key: `BIR-${from + index}` })), total, nextCursor });
const documents = (...paths) => ({ files: paths.map(path => ({ path, folder: false })), documents: [], fileCount: paths.length, hitCount: 0 });

/** Boot the app with the test's clock, and read and drive its Search window. */
function boot(ctx, options = {}) {
  ctx.mock.timers.enable({ apis: ['setTimeout'] });
  const scrolled = [];
  const t = bootApp({ actions: true, ...options, setup(w) { w.Element.prototype.scrollIntoView = function () { scrolled.push(this); }; w.opened = []; w.open = address => { w.opened.push(address); }; options.setup?.(w); } });
  const all = selector => [...t.d.querySelectorAll(selector)];
  const requests = () => t.calls.filter(call => call.method === 'request' && /search\?/.test(call.args[0]));
  return Object.assign(t, {
    scrolled,
    window: () => t.d.querySelector('.search-dialog'),
    input: () => t.d.querySelector('.search-dialog input'),
    key(key, init = {}, target = t.d.activeElement) {
      const event = new t.w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
      target.dispatchEvent(event); return event;
    },
    openSearch: () => t.key('k', { ctrlKey: true, code: 'KeyK' }),
    async type(text, { wait = 120 } = {}) {
      t.input().value = text; t.input().dispatchEvent(new t.w.Event('input', { bubbles: true }));
      ctx.mock.timers.tick(wait); await settle();
    },
    tick: ms => ctx.mock.timers.tick(ms),
    /** The addresses asked for that still wait for an answer. */
    asked: () => requests().filter(call => !call.settled).map(call => decodeURIComponent(call.args[0])),
    async reply(source, value) {
      const call = requests().find(item => !item.settled && item.args[0].includes(source === 'knowledge' ? '/knowledge/search' : '/api/search'));
      assert(call, `a request to ${source} waits`);
      if (value instanceof Error) call.reject(value); else call.resolve(value);
      await settle();
    },
    rows: () => all('.search-group:not([inert]) [role="option"]').map(row => row.querySelector('.mono')?.textContent ?? row.querySelector('b')?.textContent ?? row.textContent),
    text: () => t.d.querySelector('.search-results').textContent.replace(/\s+/g, ' ').trim(),
    selected: () => { const id = t.input().getAttribute('aria-activedescendant'), row = all('[aria-selected="true"]'); assert.deepEqual(row.map(item => item.id), id ? [id] : []); return row[0] ? row[0].querySelector('.mono')?.textContent ?? row[0].querySelector('b')?.textContent ?? row[0].textContent : null; },
    said: () => t.d.querySelector('.search-dialog [role="status"]').textContent,
    click(target, init = {}) { const event = new t.w.MouseEvent('click', { bubbles: true, cancelable: true, ...init }); target.dispatchEvent(event); return event; },
  });
}
const unavailable = () => new ApiError('Unavailable', { status: 503, code: 'unavailable' });

test('the shortcut and the icon beside the brand open Search, and it closes back to where focus was', ctx => {
  const t = boot(ctx), filter = t.d.querySelector('[aria-label="Filter tasks"]'), app = t.d.getElementById('app');
  filter.focus();
  assert(t.openSearch().defaultPrevented);
  assert.equal(t.d.activeElement, t.input()); assert(app.inert); assert(t.d.querySelector('.search-results').hidden, 'only the field shows');
  assert(t.key('Escape').defaultPrevented);
  assert.equal(t.window(), null); assert(!app.inert); assert.equal(t.d.activeElement, filter);
  // The key in the K place of a keyboard without Latin letters.
  t.key('л', { ctrlKey: true, code: 'KeyK' }); assert(t.window());
  t.key('k', { ctrlKey: true, repeat: true }); assert(t.window(), 'a held shortcut changes nothing');
  t.openSearch(); assert.equal(t.window(), null, 'the shortcut closes it too');
  const button = t.d.querySelector('.sidebar-brand [aria-label="Search"]');
  assert.equal(button.title, 'Search · Ctrl+K');
  t.click(button); assert(t.window()); t.click(t.d.querySelector('.search-layer .scrim'));
  assert.equal(t.window(), null); assert.equal(t.d.activeElement, button);
  t.openSearch(); t.click(t.d.querySelector('[data-search-cancel]')); assert.equal(t.window(), null);
  t.openSearch(); t.w.dispatchEvent(new t.w.PopStateEvent('popstate')); assert.equal(t.window(), null, 'Back closes it');
  t.openSearch(); t.runtime.publish({ type: 'auth' }); assert.equal(t.window(), null, 'so does the end of the session');
});

test('Search closes what shows over the page, and gives focus back to what opened it', async ctx => {
  const t = boot(ctx, { route: 'task/BIR-079' }), calendar = t.d.getElementById('tpDl-input').closest('.date-field').querySelector('button');
  calendar.focus(); t.click(calendar); t.tick(0); assert(t.d.querySelector('.pop').contains(t.d.activeElement));
  t.openSearch(); assert.equal(t.d.querySelector('.pop'), null); t.key('Escape'); assert.equal(t.d.activeElement, calendar);
  const comment = t.d.getElementById('cmtIn');
  comment.focus(); comment.value = '@ro'; comment.setSelectionRange(3, 3); comment.dispatchEvent(new t.w.Event('input', { bubbles: true })); assert(t.d.querySelector('.mention-picker'));
  t.openSearch(); assert.equal(t.d.querySelector('.mention-picker'), null); t.key('Escape'); assert.equal(t.d.activeElement, comment);
  const profile = t.d.querySelector('.me-chip');
  profile.focus(); t.click(profile); assert(t.d.querySelector('.menu'));
  t.openSearch(); assert.equal(t.d.querySelector('.menu'), null); t.key('Escape'); assert.equal(t.d.activeElement, profile);
  t.w.innerWidth = 390; const toggle = t.d.querySelector('.menu-btn');
  toggle.focus(); t.click(toggle); assert(t.d.querySelector('#app.side-open'));
  t.openSearch(); assert.equal(t.d.querySelector('#app.side-open'), null); t.key('Escape'); assert.equal(t.d.activeElement, toggle);
});

test('while Search shows, the page and its messages take no input, and another page closes it for good', async ctx => {
  const t = boot(ctx); t.A.toast('Task saved'); t.openSearch();
  const messages = t.d.querySelector('#toast-region .toast-stack'); assert(messages.inert);
  t.w.location.hash = '#/roadmap/BIR'; await new Promise(resolve => t.w.addEventListener('hashchange', resolve, { once: true }));
  assert.equal(t.window(), null); assert(!messages.inert); assert.equal(t.A.context().view, 'roadmap');
  // Nothing of the closed window stays behind to close the next one.
  t.openSearch(); const second = t.window(); t.key('Escape'); t.openSearch(); assert(t.window()); assert.notEqual(t.window(), second);
});

test('Search waits for a form or a question to close, and leaves other keys and signed-out pages alone', ctx => {
  const t = boot(ctx);
  for (const init of [{ ctrlKey: true, shiftKey: true }, { ctrlKey: true, altKey: true }, { metaKey: true }, { ctrlKey: true, metaKey: true }]) assert(!t.key('k', init, t.d.body).defaultPrevented);
  t.A.openModal('task'); assert(t.openSearch().defaultPrevented, 'the browser does not answer it either'); assert.equal(t.window(), null);
  t.A.closeOverlays();
  t.A.confirm({ title: 'Delete?', text: '', action: 'Delete', confirm() {} }); t.openSearch(); assert.equal(t.window(), null);
  t.key('Escape');
  t.D.session = null; assert(!t.openSearch().defaultPrevented); assert.equal(t.window(), null);
});

test('on Apple devices only Command opens Search', ctx => {
  const t = boot(ctx, { setup: w => Object.defineProperty(w.navigator, 'platform', { value: 'MacIntel' }) });
  assert(!t.openSearch().defaultPrevented, 'Ctrl+K deletes the rest of the line'); assert.equal(t.window(), null);
  assert(t.key('k', { metaKey: true }).defaultPrevented); assert(t.window());
  assert.equal(t.d.querySelector('.sidebar-brand [aria-label="Search"]').title, 'Search · ⌘K');
});

test('a pause in typing searches tasks, epics and the Knowledge of the project on screen', async ctx => {
  const t = boot(ctx); t.openSearch();
  await t.type('c'); assert.deepEqual(t.asked(), []);
  await t.type('card', { wait: 119 }); assert.deepEqual(t.asked(), []);
  t.tick(1);
  assert.deepEqual(t.asked(), ['/api/search?query=card&projectId=p1&limit=5', '/api/projects/p1/knowledge/search?q=card']);
  // Knowledge waits for the tasks, so that nothing moves under the pointer.
  await t.reply('knowledge', documents('card-limits.md', 'cards')); assert.deepEqual(t.rows(), []);
  await t.reply('work', { tasks: tasks(2), epics: tasks(0) });
  assert.deepEqual(t.rows(), ['BIR-1', 'BIR-2', 'card-limits.md', 'cards']); assert.equal(t.selected(), 'BIR-1'); assert.equal(t.said(), '4 results');
  await t.type('card  ', { wait: 500 }); assert.deepEqual(t.asked(), [], 'spaces around it change nothing');
  // The old rows stay until the new ones come, and an answer to an older query never shows.
  await t.type('cards'); await t.type('cards 2'); assert.equal(t.asked().length, 2); assert.equal(t.rows().length, 4);
  const old = t.d.querySelector('.search-hit');
  await t.reply('work', { tasks: tasks(1, { from: 9 }) }); assert.deepEqual(t.rows(), ['BIR-9']); assert.equal(t.said(), '4 results');
  assert(!old.isConnected, 'a press that began on an old row opens nothing');
  await t.reply('knowledge', documents()); assert.deepEqual(t.rows(), ['BIR-9']); assert.equal(t.said(), '1 result');
  await t.type('card'); await t.type(''); assert.deepEqual(t.asked(), []);
  assert(t.d.querySelector('.search-results').hidden); assert.equal(t.selected(), null); assert.equal(t.input().getAttribute('aria-expanded'), 'false');
});

test('under new results, what Knowledge found for the older query can\'t be opened, and gives way when the answer takes a while', async ctx => {
  const t = boot(ctx); t.openSearch();
  const knowledge = () => t.d.getElementById('search-knowledge')?.parentElement, waits = () => knowledge()?.querySelectorAll('.skeleton').length ?? 0;
  await t.type('card'); await t.reply('work', { tasks: tasks(1) }); assert.equal(knowledge(), undefined);
  t.tick(200); assert.equal(waits(), 6, 'the first answer can take a while too');
  await t.reply('knowledge', documents('card-limits.md')); assert.deepEqual([waits(), t.rows()], [0, ['BIR-1', 'card-limits.md']]);
  await t.type('cash'); await t.reply('work', { tasks: tasks(1, { from: 7 }) });
  assert(knowledge().hasAttribute('inert')); assert.match(knowledge().textContent, /card-limits\.md/);
  t.key('ArrowUp'); assert.equal(t.selected(), 'BIR-7', 'only the new results take part');
  t.tick(200); assert.equal(waits(), 6); assert.doesNotMatch(t.text(), /card-limits/);
  await t.reply('knowledge', documents('cash.md')); assert(!knowledge().hasAttribute('inert')); t.key('ArrowUp'); assert.equal(t.selected(), 'cash.md');
  // Enter still waits for an answer that takes a while.
  await t.type('cashier'); await t.reply('work', { tasks: tasks(0) }); t.key('Enter'); t.tick(200); assert.equal(waits(), 6);
  await t.reply('knowledge', documents('cashier.md')); assert.equal(t.window(), null); await settle();
  assert.equal(t.w.location.hash, '#/knowledge/BIR/blob/cashier.md');
});

test('Search says that it waits, that nothing was found and that it failed', async ctx => {
  const t = boot(ctx); t.openSearch();
  await t.type('card'); assert(t.d.querySelector('.search-results').hidden);
  t.tick(200); assert.equal(t.d.querySelectorAll('.search-results .skeleton').length, 6);
  // Without a task or epic, only Knowledge can still say what there is.
  await t.reply('work', { tasks: tasks(0) }); assert.equal(t.text(), '');
  await t.reply('knowledge', documents()); assert.equal(t.text(), 'No results for “card”'); assert.equal(t.said(), 'No results');
  await t.type('cards'); t.tick(200); assert.equal(t.d.querySelector('.search-results').getAttribute('aria-busy'), 'true');
  await t.reply('work', unavailable()); assert.equal(t.text(), 'Search is unavailableRetry'); assert(!t.d.querySelector('.search-results').hasAttribute('aria-busy'));
  await t.reply('knowledge', documents('cards.md')); assert.equal(t.said(), 'Search is unavailable');
  assert.equal(t.input().value, 'cards');
  const retry = t.d.querySelector('[data-search-retry]'); retry.focus(); t.click(retry); assert.equal(t.d.activeElement, t.input());
  await t.reply('work', { tasks: tasks(1) }); await t.reply('knowledge', unavailable());
  assert.deepEqual(t.rows(), ['BIR-1']); assert.match(t.text(), /Knowledge Birch Grove ?Couldn’t search KnowledgeRetry$/); assert.equal(t.said(), '1 result. Couldn’t search Knowledge');
  t.click(t.d.querySelector('[data-search-retry]')); await t.reply('work', { tasks: tasks(1) }); await t.reply('knowledge', documents('cards.md'));
  assert.deepEqual(t.rows(), ['BIR-1', 'cards.md']);
});

test('the arrows choose a row, and Enter opens it here or in a new tab', async ctx => {
  const t = boot(ctx); t.openSearch();
  await t.type('card'); await t.reply('work', { tasks: tasks(3) });
  assert(t.key('ArrowDown').defaultPrevented); assert.equal(t.selected(), 'BIR-2');
  await t.reply('knowledge', documents('cards.md')); assert.equal(t.selected(), 'BIR-2', 'more results leave the choice alone');
  t.key('ArrowUp'); t.key('ArrowUp'); assert.equal(t.selected(), 'cards.md', 'from the first row to the last');
  assert.match(t.scrolled.at(-1).textContent, /cards\.md/, 'the choice comes into view');
  t.key('ArrowDown'); assert.equal(t.selected(), 'BIR-1');
  assert(!t.key('ArrowDown', { shiftKey: true }).defaultPrevented, 'with Shift it selects text');
  t.key('Enter', { isComposing: true }); assert(t.window());
  t.key('Enter', { ctrlKey: true }); assert.deepEqual(t.w.opened, ['#/task/BIR-1']); assert(t.window());
  t.key('Enter'); assert.equal(t.window(), null); await settle();
  assert.equal(t.w.location.hash, '#/task/BIR-1');
});

test('Enter before the results opens the first one once it comes', async ctx => {
  const t = boot(ctx); t.openSearch();
  await t.type('card', { wait: 0 }); t.key('Enter'); assert.equal(t.asked().length, 2, 'without waiting for a pause');
  await t.reply('work', { tasks: tasks(0) }); assert(t.window());
  await t.reply('knowledge', documents('card limits.md')); assert.equal(t.window(), null); await settle();
  assert.equal(t.w.location.hash, '#/knowledge/BIR/blob/card%20limits.md');
  t.openSearch(); await t.type('card'); await t.reply('work', { tasks: tasks(1) }); await t.reply('knowledge', documents());
  // The rows of the old query are not what was asked for, and new typing takes Enter back.
  await t.type('other', { wait: 0 }); t.key('Enter'); assert(t.window());
  await t.type('other card'); await t.reply('work', { tasks: tasks(1) }); assert(t.window());
  // After a failure it tries again.
  await t.type('more'); await t.reply('work', unavailable()); await t.reply('knowledge', documents()); t.key('Enter'); assert.equal(t.asked().length, 2);
  await t.reply('work', { tasks: tasks(1) }); assert.equal(t.window(), null);
});

test('Enter before the results counts once, whatever still comes after the first ones', async ctx => {
  const t = boot(ctx); t.openSearch();
  await t.type('card'); t.key('Enter', { ctrlKey: true }); await t.reply('work', { tasks: tasks(1) }); await t.reply('knowledge', documents('cards.md'));
  assert.deepEqual(t.w.opened, ['#/task/BIR-1']); assert.equal(t.said(), '2 results');
  await t.type('cards'); t.key('Enter'); await t.reply('work', { tasks: tasks(1) }); assert.equal(t.window(), null);
  await settle(); const focus = t.d.activeElement; assert.equal(focus.tagName, 'H1'); t.tick(200); await settle(); assert.equal(t.d.activeElement, focus);
});

test('a held Enter opens nothing, and one with nothing to wait for is not kept for later', async ctx => {
  const t = boot(ctx); t.openSearch(); await t.type('card'); await t.reply('work', { tasks: tasks(1) }); t.key('Enter', { repeat: true }); assert(t.window());
  await t.type('cards'); await t.reply('work', { tasks: tasks(0) }); await t.reply('knowledge', unavailable()); t.key('Enter');
  t.click(t.d.querySelector('[data-search-retry]')); await t.reply('work', { tasks: tasks(1) }); assert.deepEqual([t.selected(), t.rows()], ['BIR-1', ['BIR-1']]);
});

test('a group shows the rest of its results in place', async ctx => {
  const t = boot(ctx); t.openSearch();
  await t.type('card'); await t.reply('work', { tasks: tasks(5, { total: 7, nextCursor: 'after 5' }) }); await t.reply('knowledge', documents('1.md', '2.md', '3.md', '4.md', '5.md', '6.md'));
  assert.deepEqual(t.rows().filter(row => /^Show/.test(row)), ['Show all 7', 'Show all 6']);
  for (let step = 0; step < 5; step++) t.key('ArrowDown');
  assert.equal(t.selected(), 'Show all 7'); t.key('Enter');
  assert.deepEqual(t.asked(), ['/api/search?query=card&projectId=p1&cursor=after+5&limit=50']);
  await t.reply('work', unavailable()); assert.equal(t.selected(), 'Couldn’t load more · Retry'); assert.equal(t.said(), 'Couldn’t load more');
  t.key('Enter'); assert.equal(t.said(), ''); t.click(t.d.querySelector('[aria-selected="true"]'), { ctrlKey: true });
  // A task that moved meanwhile comes again, and so does the answer to a second press.
  const rest = { tasks: { ...tasks(3, { from: 5, total: 7 }), words: ['limits'] } };
  await t.reply('work', rest); assert.equal(t.selected(), 'BIR-6', 'the first new row takes its place'); t.key('ArrowDown');
  await t.reply('work', rest); assert.deepEqual(t.rows().slice(0, 7), ['BIR-1', 'BIR-2', 'BIR-3', 'BIR-4', 'BIR-5', 'BIR-6', 'BIR-7']); assert.equal(t.selected(), 'BIR-7');
  assert.deepEqual([...t.d.querySelectorAll('[aria-selected="true"] mark')].map(mark => mark.textContent), ['Card', 'limits'], 'with the words of every answer marked');
  t.click(t.d.querySelector('[data-search-more="knowledge"]')); assert.deepEqual(t.rows().slice(7), ['1.md', '2.md', '3.md', '4.md', '5.md', '6.md']);
  // The rest of an older query is not asked for once something else is typed.
  await t.type('cards'); await t.reply('work', { tasks: tasks(5, { total: 7, nextCursor: 'after 5' }) }); await t.reply('knowledge', documents());
  await t.type('cash', { wait: 0 }); t.click(t.d.querySelector('[data-search-more="tasks"]')); await settle(); assert.deepEqual(t.asked(), []);
  // Neither does it say that they failed to load when typing stopped them.
  await t.type('cards'); await t.reply('work', { tasks: tasks(5, { total: 7, nextCursor: 'after 5' }) }); await t.reply('knowledge', documents());
  t.click(t.d.querySelector('[data-search-more="tasks"]')); await t.type('cash', { wait: 0 }); assert.equal(t.said(), ''); assert(!t.text().includes('Retry'));
});

test('a project that shows under the window by then is the one it searches', async ctx => {
  const t = boot(ctx); t.openSearch(); t.A.selectProject('p2');
  await t.type('card'); assert.deepEqual(t.asked(), ['/api/search?query=card&projectId=p2&limit=5', '/api/projects/p2/knowledge/search?q=card']);
});

test('a click opens a result, and one with a modifier leaves the window open', async ctx => {
  const t = boot(ctx); t.openSearch();
  await t.type('card'); await t.reply('work', { tasks: tasks(2) });
  const row = t.d.querySelectorAll('.search-hit')[1];
  await t.reply('knowledge', documents('cards.md')); assert(row.isConnected, 'a click that began before Knowledge answered still counts');
  assert(!t.click(row, { ctrlKey: true }).defaultPrevented); assert(t.window());
  // Rows that move under a pointer at rest don't take the selection.
  const move = moved => { const event = new t.w.MouseEvent('mousemove', { bubbles: true }); Object.defineProperty(event, 'movementX', { value: moved }); row.dispatchEvent(event); };
  move(0); assert.equal(t.selected(), 'BIR-1'); move(3); assert.equal(t.selected(), 'BIR-2');
  const press = new t.w.MouseEvent('mousedown', { bubbles: true, cancelable: true }); row.dispatchEvent(press); assert(press.defaultPrevented, 'focus stays in the field');
  assert(t.click(row).defaultPrevented); assert.equal(t.window(), null); await settle();
  assert.equal(t.w.location.hash, '#/task/BIR-2');
});

test('a result asks before it leaves typed text', async ctx => {
  const t = boot(ctx, { route: 'task/BIR-079' }), comment = t.d.getElementById('cmtIn'), page = t.w.location.hash;
  comment.focus(); comment.value = 'Not sent yet';
  t.openSearch(); await t.type('card'); await t.reply('work', { tasks: tasks(1) });
  t.key('Enter'); await settle();
  assert.equal(t.window(), null); assert.equal(t.d.getElementById('confirmation-title').textContent, 'Discard changes?');
  t.click(t.d.querySelector('[data-confirm-cancel]')); await settle();
  assert.equal(t.w.location.hash, page); assert.equal(comment.value, 'Not sent yet'); assert.equal(t.d.activeElement, comment);
});

test('a dialog that came under the window shows before a result opens', async ctx => {
  const t = boot(ctx, { route: 'users' }), page = t.w.location.hash; t.openSearch();
  await t.type('card'); await t.reply('work', { tasks: tasks(1) });
  t.A.showTemporaryPassword(t.D.users.find(user => user.id !== t.D.session.userId).id, 'shown-once', { wait: true });
  t.key('Enter'); await settle();
  assert.equal(t.window(), null); assert(t.d.getElementById('tmpPw'), 'a one-time password is never lost'); assert.equal(t.w.location.hash, page);
});

test('on a touch screen no row is selected before a tap, and Enter puts the keyboard away', async ctx => {
  const t = boot(ctx, { media: query => query.includes('hover: none') || query.includes('reduced-motion') }); t.openSearch();
  await t.type('card'); await t.reply('work', { tasks: tasks(2) }); assert.equal(t.selected(), null);
  t.key('Enter'); assert(t.window()); assert.notEqual(t.d.activeElement, t.input());
  t.input().focus(); t.d.querySelector('.search-results').dispatchEvent(new t.w.Event('touchmove', { bubbles: true })); assert.notEqual(t.d.activeElement, t.input());
});
