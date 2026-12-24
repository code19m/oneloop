// views/app/event-form.js: the form that logs an event in the place of a task's comment box.
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootApp, settle } = require('../../support/dom.cjs');

// A change of the activity is read 60 ms after it, together with others of the same moment.
const { timers } = test.mock;
test.beforeEach(() => timers.enable({ apis: ['setTimeout'] }));
test.afterEach(() => timers.reset());

const NAMES = [
  { title: 'Plan', names: [{ name: 'Plan started', effect: 'Starts Plan', starts: 'plan' }] },
  { title: 'Test', names: [{ name: 'Tests started', effect: 'Starts Test', starts: 'test' }, { name: 'Tests passed' }, { name: 'Tests failed', failed: true }] },
  { title: 'Waiting', names: [{ name: 'Waiting for access', effect: 'Starts waiting', starts: 'waiting' }] },
];
/** An instant of these pages, in Unix seconds. Their time zone is five hours ahead of UTC. */
const at = time => Date.parse(`${time.replace(' ', 'T')}:00+05:00`) / 1000;
/** An event as the server sends it. */
const logged = (id, name, time, values) => ({ id, name, note: '', at: at(time), loggedAt: at(time), authorId: 'taylorwu', authorName: 'Taylor Wu', revision: 1, ...values });

/**
 * The page of BIR-079, which was created on 22 December 2026 at 09:00 and is
 * in its tests since 16:00 on the 23rd. It is 16:47:30 now. `values` change
 * the task.
 */
function eventPage(values = {}, { prepare, api, ...options } = {}) {
  const server = { place: 'test', entries: [{ event: logged('tests', 'Tests started', '2026-12-23 16:00'), silentAt: at('2026-12-23 18:00'), running: 'work' }], comments: [] };
  const t = bootApp({ route: 'task/BIR-079', actions: true, ...options, api: {
    serverNow: () => at('2026-12-23 16:47') * 1000 + 30_000, eventNames: async () => NAMES,
    comments: async () => ({ items: server.comments, nextCursor: null }), taskActivity: async () => ({ visits: [{ place: server.place, entries: server.entries }] }), ...api,
  }, prepare(D, w) {
    D.timeZone = 'Asia/Tashkent';
    Object.assign(D.tasks.find(task => task.id === 'BIR-079'), { created: at('2026-12-22 09:00') * 1000, ...values });
    prepare?.(D, w);
  } });
  const $ = selector => t.d.querySelector(selector), field = name => $(`#event-${name}`);
  const page = {
    ...t, $, field, server,
    form: () => $('.event-form'),
    chip: () => $('.event-chip > span:not(.sr-only)').textContent,
    effect: () => $('.event-effect').textContent.trim(),
    /** The names that the list offers, or null while it is closed. */
    offered: () => $('.event-names').hidden ? null : [...t.d.querySelectorAll('.event-option')].map(option => [...option.querySelectorAll('span:not(.event-mark),small')].map(part => part.textContent).filter(Boolean).join(' · ')),
    type(element, text) { element.focus(); element.value = text; element.dispatchEvent(new t.w.Event('input', { bubbles: true })); },
    key(key, values = {}) { const press = new t.w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...values }); t.d.activeElement.dispatchEvent(press); return press.defaultPrevented; },
    /** Open the form once the page has loaded, and with `name` choose it. */
    async open(name) { await settle(); $('.comment-box .event-switch').click(); await settle(); if (name) { page.type(field('name'), name); page.key('Enter'); } },
    /** Press Log event with the mouse, which first presses its button down. */
    submit: (detail = 1) => ['mousedown', 'click'].forEach(type => $('.event-form [type=submit]').dispatchEvent(new t.w.MouseEvent(type, { bubbles: true, cancelable: true, detail }))),
    /** Press Log event or Cancel, which stand in the same place. A double-click ends with a press whose `detail` is 2. */
    turn(detail = 1) { const button = $('.comment-composer-home > :not([hidden]) .event-switch'); button.focus(); button.dispatchEvent(new t.w.MouseEvent('click', { bubbles: true, detail })); },
    /** Give a command, or the last one, an answer that never came. */
    async fail(command = t.commands.at(-1)) { command.reject(new t.w.TestApiError('Unable to reach oneloop', { code: 'network_error', uncertain: true })); await settle(); },
    /** What a screen reader says now. */
    async said() { await new Promise(resolve => t.w.requestAnimationFrame(resolve)); return $('[data-announce=polite]').textContent; },
    /** The server logs the event of the last command. */
    async accept(id = 'new') {
      const { payload } = t.commands.at(-1), event = logged(id, payload.event, '2026-12-23 16:47', { note: payload.note, ...(payload.at ? { at: payload.at } : {}) });
      server.entries = [...server.entries, { event }];
      t.commands.at(-1).resolve({ entities: [{ entityType: 'taskEvent', ...event }], events: [{}] }); await settle(); timers.tick(60); await settle();
    },
  };
  return page;
}

test('Log event takes the place of the comment box, whose text stays, and Cancel gives it back', async () => {
  const t = eventPage(); await settle();
  t.type(t.$('#cmtIn'), 'Half a comment');
  await t.open();
  assert.equal(t.$('.comment-box').hidden, true); assert.equal(t.d.activeElement, t.field('name'));
  assert.equal(t.chip(), 'Now'); assert.equal(t.$('.event-form [type=submit]').disabled, true, 'an event needs a name');
  // The names of the stage that the task is in come first, each with what it does.
  assert.deepEqual([...t.d.querySelectorAll('.event-group')].map(title => title.textContent), ['Test', 'Plan', 'Waiting']);
  assert.deepEqual(t.offered(), ['Tests started · Starts Test', 'Tests passed', 'Tests failed', 'Plan started · Starts Plan', 'Waiting for access · Starts waiting']);
  assert(t.key('Escape')); assert.equal(t.offered(), null); assert(t.form(), 'the first Escape closes the list');
  t.key('Escape'); assert.equal(t.form(), null);
  assert.equal(t.$('.comment-box').hidden, false); assert.equal(t.$('#cmtIn').value, 'Half a comment'); assert.equal(t.d.activeElement, t.$('.comment-box .event-switch'));
  // A reply needs the box: it takes its place back, and the form keeps its text.
  t.server.comments = [{ id: 'c1', authorId: 'robin', authorName: 'Robin Vale', rootId: 'c1', content: 'Ready?', mentions: [], createdAt: at('2026-12-23 16:30'), revision: 1 }];
  await t.w.OneloopCollaboration.loadTaskPage('BIR-079');
  await t.open('Tests passed'); t.$('.reply-action').click();
  assert.equal(t.form(), null); assert.equal(t.d.activeElement, t.$('#cmtIn'));
  await t.open(); assert.equal(t.field('name').value, 'Tests passed'); assert.equal(t.d.activeElement, t.field('note'));
});

test('the list offers the ready names with the typed text in them, and the text itself as a name of one\'s own', async () => {
  const t = eventPage(); await t.open();
  for (const [text, ...offered] of [
    ['start', 'Tests started · Starts Test', 'Plan started · Starts Plan', 'Use “start”'],
    // A ready name in any letter case and with any spaces is that name.
    ['  tests   PASSED ', 'Tests passed'],
    ['Load test started', 'Use “Load test started”'],
    ['<b>bold</b>', 'Use “<b>bold</b>”'],
  ]) { t.type(t.field('name'), text); assert.deepEqual(t.offered(), offered, text); }
  assert.equal(t.form().querySelector('b'), null);
});

test('Log event picks what the list offers for an unfinished name, as Enter does, and logs a finished one', async () => {
  const t = eventPage(); await t.open(); const send = t.$('.event-form [type=submit]'), isGray = () => send.getAttribute('aria-disabled') === 'true';
  t.type(t.field('name'), 'passed'); assert(isGray()); t.submit(); t.submit(2);
  assert.equal(t.commands.length, 0, 'the second press of a double-click logs nothing either'); assert.equal(t.field('name').value, 'Tests passed'); assert.equal(t.offered(), null); assert.equal(t.d.activeElement, t.field('note')); assert(!isGray());
  t.type(t.field('name'), 'Soak test'); assert(isGray()); t.submit(); assert.equal(t.effect(), 'EffectStarts nothing'); assert.equal(t.commands.length, 0);
  t.type(t.field('name'), 'tests failed'); assert(t.offered()); assert(!isGray(), 'the whole of a ready name'); t.submit();
  assert.equal(t.commands[0].payload.event, 'tests failed');
});

test('arrow keys move through the names, Enter picks one, and a held or composing Enter does nothing', async () => {
  const t = eventPage(); await t.open();
  const active = () => t.d.getElementById(t.field('name').getAttribute('aria-activedescendant')), names = t.offered().length;
  assert.equal(active().getAttribute('aria-selected'), 'true'); assert.match(active().textContent, /^Tests started/);
  t.key('ArrowUp'); assert.match(active().textContent, /^Tests started/, 'the first one is the end');
  for (let press = 0; press < names + 2; press++) t.key('ArrowDown');
  assert.match(active().textContent, /^Waiting for access/, 'and so is the last');
  t.key('Enter', { isComposing: true }); t.key('Enter', { repeat: true }); assert(t.offered(), 'the list is still open');
  t.key('Enter');
  assert.equal(t.offered(), null); assert.equal(t.field('name').value, 'Waiting for access'); assert.equal(t.effect(), 'Starts waiting'); assert.equal(t.d.activeElement, t.field('note'));
  // The list opens again at the name that was chosen, among all of them.
  t.field('name').focus(); t.key('ArrowDown'); assert.equal(t.offered().length, names); assert.match(active().textContent, /^Waiting for access/);
});

test('an event is sent once, and then shows in the list, marked, while the comment box comes back', async () => {
  const t = eventPage(); await t.open('Tests passed');
  t.type(t.field('note'), '  214 tests '); assert(t.key('Enter', { repeat: true }), 'the Enter that picked the name, still held, logs nothing');
  // Safari leaves the focus to the page when a button is pressed. While the event is on its way, it is on that button.
  t.d.activeElement.blur(); t.submit(); const send = t.$('.event-form [type=submit]');
  assert.deepEqual([t.commands[0].operation, t.commands[0].payload], ['task.event.log', { taskId: 'bir-079', event: 'Tests passed', note: '214 tests' }]);
  assert(t.field('name').readOnly && t.field('note').readOnly && t.$('.event-chip').disabled); assert.deepEqual([t.d.activeElement, send.disabled, send.getAttribute('aria-disabled')], [send, false, 'true']);
  send.click(); assert.equal(t.commands.length, 1);
  // Its row comes below what shows of the page, which goes there.
  let shows; const box = (top, height) => ({ top, height, bottom: top + height, left: 0, right: 0, width: 0 }), { prototype } = t.w.Element;
  prototype.getBoundingClientRect = function () { return this.matches('.task-page') ? box(0, 200) : this.matches('[data-feed-key="event-new"]') ? box(300, 40) : box(0, 0); };
  Object.defineProperties(prototype, { clientHeight: { get: () => 200 }, scrollHeight: { get: () => 1000 }, scrollTo: { value: ({ top }) => { shows = top; } } });
  await t.accept(); assert.equal(await t.said(), 'Event logged'); assert.equal(shows, 140);
  const row = t.$('[data-feed-key="event-new"]'); assert.match(row.textContent, /Tests passed 214 tests/); assert(row.classList.contains('is-found'));
  assert.equal(t.form(), null); assert.equal(t.$('.comment-box').hidden, false); assert.equal(t.d.activeElement, t.$('.comment-box .event-switch'));
  await t.open('Tests failed'); t.submit(); t.$('.tp-title').focus(); await t.accept('later'); assert.equal(t.d.activeElement, t.$('.tp-title'), 'someone who went on elsewhere stays there');
  await t.open(); assert.equal(t.field('name').value, '', 'the next event starts empty');
});

test('a name of one\'s own can start a stage or a wait, which a ready name decides by itself', async () => {
  const t = eventPage(); await t.open();
  t.type(t.field('name'), 'Load test started'); assert.equal(t.effect(), '', 'it may still become any name');
  t.$('.event-chip').focus();
  assert.equal(t.offered(), null); assert.equal(t.effect(), 'EffectStarts nothing');
  t.$('#select-event-starts').click();
  assert.deepEqual([...t.d.querySelectorAll('#select-event-starts-list .pop-opt')].map(option => option.textContent), ['Nothing', 'Plan', 'Build', 'Test', 'Review', 'Ship', 'Waiting']);
  [...t.d.querySelectorAll('#select-event-starts-list .pop-opt')].at(3).click();
  assert.equal(t.effect(), 'EffectStarts Test');
  t.submit(); assert.deepEqual(t.commands[0].payload, { taskId: 'bir-079', event: 'Load test started', note: '', starts: 'test' }); await t.accept();
  // What one name started doesn't go on to the next.
  await t.open(); t.type(t.field('name'), 'Load test started'); t.$('.event-chip').focus(); t.$('#select-event-starts').click(); [...t.d.querySelectorAll('#select-event-starts-list .pop-opt')].at(3).click();
  t.type(t.field('name'), 'Tests passed'); t.key('Enter'); t.type(t.field('name'), 'Soak test'); t.key('Enter');
  assert.equal(t.effect(), 'EffectStarts nothing');
});

test('an event happens now unless the person sets its time, from the task\'s creation until now', async () => {
  const t = eventPage(), wrong = () => t.$('.event-when [aria-invalid=true]');
  for (const { day, time, chip = time ?? 'Now', at: instant, error } of [
    {},
    { time: '16:00', at: '2026-12-23 16:00' },
    { time: '0905', chip: '09:05', at: '2026-12-23 09:05' },
    { time: '8:05', chip: '08:05', at: '2026-12-23 08:05' },
    { time: '16:47', at: '2026-12-23 16:47' },
    { time: '16:48', error: 'Time can’t be in the future.' },
    { day: '2026-12-22', time: '09:00', chip: 'Dec 22, 09:00', at: '2026-12-22 09:00' },
    { day: '2026-12-22', time: '08:59', chip: 'Dec 22, 08:59', error: 'Time can’t be before the task was created.' },
    { time: '24:00', error: 'Enter a time such as 14:30.' },
    { day: '2026-12-24', error: 'Time can’t be in the future.' },
    { day: '2026-12-21', error: 'Time can’t be before the task was created.' },
    { day: '2026-13-40', error: 'Enter a valid date in YYYY-MM-DD format.' },
  ]) {
    const label = `${day ?? ''} ${time ?? ''}`, sent = t.commands.length; await t.open('Tests passed');
    if (day || time) { t.$('.event-chip').click(); assert.equal(t.d.activeElement, t.field('time')); assert.equal(t.field('time').value, '16:47'); }
    if (day) { const date = t.$('#event-day-input'); t.type(date, day); date.blur(); }
    if (time) t.type(t.field('time'), time);
    t.submit();
    assert.equal(t.chip(), chip, label);
    if (error) {
      assert.equal(t.commands.length, sent, label); assert.equal(t.$('.event-when').hidden, false);
      assert.equal(t.$('.event-when .ferr').textContent, error); assert(wrong(), label); assert.equal(t.d.activeElement, wrong());
      t.$('.event-now').click(); assert.equal(t.chip(), 'Now'); t.submit();
    }
    assert.equal(t.commands.length, sent + 1, label); assert.equal(t.commands.at(-1).payload.at, instant && at(instant), label); await t.accept(`logged-${sent}`);
  }
  // What was wrong with the time on one date says nothing about another one.
  const set = (field, text) => { t.type(field, text); field.blur(); return [...t.d.querySelectorAll('.event-when .ferr')].map(({ textContent }) => textContent); };
  await t.open('Tests passed'); t.$('.event-chip').click(); assert.deepEqual(set(t.field('time'), '23:59'), ['Time can’t be in the future.']);
  assert.deepEqual(set(t.$('#event-day-input'), '2026-12-21'), ['Time can’t be before the task was created.']); assert.deepEqual(set(t.$('#event-day-input'), '2026-12-22'), []);
});

test('Enter and Escape close the time, and a press elsewhere closes what is open', async () => {
  const t = eventPage(); await t.open('Tests passed'); t.$('.event-chip').click();
  t.type(t.field('time'), '1500'); t.key('Enter');
  assert.equal(t.$('.event-when').hidden, true); assert.equal(t.chip(), '15:00'); assert.equal(t.d.activeElement, t.$('.event-chip')); assert.equal(t.commands.length, 0);
  t.$('.event-chip').click(); t.type(t.field('time'), '25:00'); t.field('time').blur(); assert.equal(t.$('.event-when .ferr').textContent, 'Enter a time such as 14:30.', 'the field says what is wrong once it is left');
  t.field('time').focus(); t.key('Escape'); assert.equal(t.$('.event-when').hidden, true); assert(t.form());
  t.$('.event-chip').click(); t.$('.tp-title').dispatchEvent(new t.w.MouseEvent('mousedown', { bubbles: true })); assert.equal(t.$('.event-when').hidden, true);
  t.field('name').click(); assert(t.offered());
  const inside = new t.w.MouseEvent('mousedown', { bubbles: true, cancelable: true }); t.$('.event-option').dispatchEvent(inside); assert(inside.defaultPrevented, 'the name keeps focus'); assert(t.offered());
});

test('on a finished task an event starts nothing, unless it happened before the task was done', async () => {
  const t = eventPage({ completedAt: at('2026-12-23 12:00') * 1000 }); await t.open();
  assert.deepEqual(t.offered().slice(0, 2), ['Tests started', 'Tests passed']); t.key('Enter'); assert.equal(t.effect(), '');
  t.$('.event-chip').click(); t.type(t.field('time'), '12:00'); t.key('Enter'); assert.equal(t.effect(), 'Starts Test');
  t.type(t.field('name'), 'Load test started'); t.key('Enter'); assert.equal(t.effect(), 'EffectStarts nothing');
  t.$('#select-event-starts').click(); [...t.d.querySelectorAll('#select-event-starts-list .pop-opt')].at(3).click();
  t.$('.event-chip').click(); t.$('.event-now').click(); assert.equal(t.effect(), '');
  t.submit(); assert.deepEqual(t.commands[0].payload, { taskId: 'bir-079', event: 'Load test started', note: '' });
});

test('names that can\'t load say so and load on Retry, and a name typed meanwhile can still be logged', async () => {
  let fails = true, reads = 0;
  const t = eventPage({}, { api: { eventNames: async () => { reads++; if (fails) throw new Error('Unavailable'); return NAMES; } } }); await t.open();
  assert.match(t.$('.event-names-state').textContent, /Could not load events/);
  t.type(t.field('name'), 'tests passed'); await settle(); assert.deepEqual(t.offered(), ['Use “tests passed”']); assert.equal(reads, 1, 'typing doesn\'t ask again');
  fails = false; t.$('.event-names-state button').click(); await settle();
  assert.equal(t.$('.event-names-state'), null); assert.deepEqual(t.offered(), ['Tests passed']); assert.equal(t.d.activeElement, t.field('name'));
});

test('an event that could not be logged stays in the form, which can send it again', async () => {
  const t = eventPage(); await t.open('Tests passed'); t.type(t.field('note'), '214 tests');
  const send = t.$('.event-form [type=submit]'); send.focus(); send.click(); await t.fail();
  assert.equal(t.field('note').value, '214 tests'); assert.equal(t.field('note').readOnly, false); assert.match(t.$('#toast-region').textContent, /Connection lost/); assert.deepEqual([t.d.activeElement, send.hasAttribute('aria-disabled')], [send, false]);
  t.submit(); assert.deepEqual(t.commands[1].payload, t.commands[0].payload); assert.equal(t.commands[1].idempotencyKey, t.commands[0].idempotencyKey, 'the server can\'t log it twice');
  await t.accept(); assert.equal(t.form(), null);
});

test('an event whose writer leaves the page while it is on its way is logged, or waits for them to come back', async () => {
  const t = eventPage(), unsaved = () => t.w.Recovery.hasUnsavedInput(), waits = () => [t.field('name').value, t.field('note').value];
  const leave = async () => { t.submit(); t.A.nav('board'); await settle(); }, back = async () => { t.A.openTask('BIR-079'); await settle(); };
  await t.open('Tests passed'); await leave(); await t.accept();
  assert.match(t.$('#toast-region').textContent, /Event logged/); assert.equal(unsaved(), false);
  await back(); assert.equal(t.form(), null);
  await t.open('Tests failed'); t.type(t.field('note'), '3 of 214'); await leave(); await t.fail();
  assert.equal(unsaved(), true, 'leaving oneloop would lose it');
  await back(); assert.deepEqual(waits(), ['Tests failed', '3 of 214']); assert.equal(t.d.activeElement, t.field('note'));
  // Back before it fails, they already write something else, which it doesn't push aside.
  for (const selector of ['.tp-title', '#cmtIn']) {
    await leave(); await back(); t.$(selector).focus(); await t.fail();
    assert.equal(t.form(), null); assert.equal(t.d.activeElement, t.$(selector)); t.turn(); assert.deepEqual(waits(), ['Tests failed', '3 of 214']);
  }
  await leave(); await back(); await t.open('Tests started'); t.d.activeElement.blur(); await t.fail(); assert.deepEqual(waits(), ['Tests started', '']); assert.equal(unsaved(), true);
  t.turn(); t.turn(); assert.deepEqual(waits(), ['Tests failed', '3 of 214']);
  // One of another task waits beside it.
  await leave(); t.A.openTask('BIR-064'); await t.open('Tests passed'); await leave(); await t.fail(t.commands.at(-2)); await t.fail();
  await back(); assert.deepEqual(waits(), ['Tests failed', '3 of 214']); t.turn(); assert.equal(unsaved(), true, 'Cancel drops only this one');
  t.A.openTask('BIR-064'); await settle(); assert.deepEqual(waits(), ['Tests passed', '']); t.turn(); assert.equal(unsaved(), false);
});

test('offline, an event stays in the form and none is removed', async () => {
  const t = eventPage(); await t.open('Tests passed');
  t.w.Recovery.observeResponse({ ok: false, error: new t.w.TestApiError('Unable to reach oneloop', { code: 'network_error' }) });
  t.submit(); t.$('.feed-remove').click();
  assert.equal(t.commands.length, 0); assert.equal(t.field('name').value, 'Tests passed'); assert.equal(t.field('name').readOnly, false);
});

test('the second press of a double-click on Log event or Cancel leaves what took its place alone', async () => {
  const t = eventPage(); await settle();
  t.turn(); t.turn(2); assert(t.form()); assert.equal(t.d.activeElement, t.field('name')); assert(t.offered(), 'the list that the press closed is open again');
  t.turn(); t.turn(2); assert.equal(t.form(), null);
  // Once the event is logged, Comment stands where its Log event was.
  t.type(t.$('#cmtIn'), 'Half a comment'); await t.open('Tests passed'); t.submit(); await t.accept();
  t.$('.comment-box [data-action=addComment]').dispatchEvent(new t.w.MouseEvent('click', { bubbles: true, detail: 2 }));
  assert.equal(t.commands.length, 1); assert.equal(t.$('#cmtIn').value, 'Half a comment');
});

test('a comment saved while its writer logs an event leaves them there', async () => {
  const t = eventPage(); await settle();
  t.type(t.$('#cmtIn'), 'Tests are green.'); t.$('#cmtIn ~ .comment-composer-actions .primary').click(); await t.open('Tests passed');
  t.commands[0].resolve({ entities: [{ id: 'c1', authorId: 'taylorwu', rootId: 'c1', replyToId: null, content: 'Tests are green.', mentions: [], createdAt: at('2026-12-23 16:47'), revision: 1 }], events: [{}] }); await settle();
  assert(t.$('[data-comment=c1]')); assert.equal(t.d.activeElement, t.field('note'));
});

test('a live update leaves the event being typed alone, and it goes with the right to change the board', async () => {
  const t = eventPage(); await t.open(); const field = t.field('name'); t.type(field, 'Tests pa'); field.setSelectionRange(2, 4);
  t.server.place = 'plan'; t.server.entries = [...t.server.entries, { event: logged('elsewhere', 'Tests failed', '2026-12-23 16:40', { failed: true }) }];
  await t.w.OneloopCollaboration.loadTaskPage('BIR-079');
  assert(t.$('[data-feed-key="event-elsewhere"]')); assert.equal(t.d.activeElement, field); assert.equal(field.value, 'Tests pa'); assert.deepEqual([field.selectionStart, field.selectionEnd], [2, 4]); assert(t.offered());
  // The task is in another stage now, whose names come first once the list opens again.
  t.type(field, 'started'); assert.deepEqual(t.offered().slice(0, 2), ['Tests started · Starts Test', 'Plan started · Starts Plan']);
  t.key('Escape'); t.type(field, 'started'); assert.deepEqual(t.offered().slice(0, 2), ['Plan started · Starts Plan', 'Tests started · Starts Test']); t.type(field, 'Tests pa');
  // The page draws anew with the same form.
  t.A.refresh(); assert.equal(t.field('name').value, 'Tests pa'); assert.equal(t.d.activeElement, t.field('name'));
  t.D.users.find(user => user.id === 'taylorwu').admin = false; t.D.projects[0].members.find(member => member.userId === 'taylorwu').permissions = []; t.A.refresh();
  assert.equal(t.form(), null); assert.equal(t.$('.comment-box').hidden, false); assert.equal(t.$('.event-switch'), null, 'someone who only reads the board logs nothing');
  assert.equal(t.w.Recovery.hasUnsavedInput(), false, 'and has nothing to lose');
});

test('an event typed but not logged asks before it is lost, and comes back after its writer signs in again', async () => {
  const t = eventPage(), unsaved = () => t.w.Recovery.hasUnsavedInput(); await t.open();
  assert.equal(unsaved(), false, 'an empty form');
  t.turn(); t.type(t.$('#cmtIn'), 'Half a comment'); t.turn();
  t.type(t.field('name'), 'Load test started'); t.key('Enter'); t.type(t.field('note'), 'k6'); t.$('#select-event-starts').click(); [...t.d.querySelectorAll('#select-event-starts-list .pop-opt')].at(3).click();
  t.$('.event-chip').click(); t.type(t.field('time'), '15:00'); t.key('Enter');
  assert.equal(unsaved(), true);
  const { session } = t.D, signIn = next => { t.D.session = next; t.runtime.publish({ type: 'auth', session: next }); t.w.Recovery.sessionChanged(next); t.A.refresh(); };
  const endSession = () => { t.w.Recovery.sessionExpired(); signIn(null); };
  endSession(); assert.equal(t.form(), null);
  signIn({ ...session, id: 'again' }); await settle();
  assert.deepEqual([t.field('name').value, t.field('note').value, t.effect(), t.chip()], ['Load test started', 'k6', 'EffectStarts Test', '15:00']);
  assert.equal(t.d.activeElement, t.field('note')); assert.equal(t.$('#cmtIn').value, 'Half a comment', 'the comment that it stands in for is back too');
  // Someone else never sees it, nor one that failed as the session ended, and both are gone then.
  for (const end of [endSession, async () => { await t.open('Tests failed'); t.submit(); endSession(); await t.fail(); }]) {
    await end(); assert.equal(unsaved(), true); signIn({ ...session, id: 'other', userId: 'robin' }); await settle(); assert.equal(t.form(), null); assert.equal(unsaved(), false);
    signIn(session); await settle(); assert.equal(t.form(), null);
  }
  // On its way, it is no longer only here. It isn't offered again as the session ends, unless it fails.
  await t.open('Tests passed'); t.submit(); assert.equal(t.w.Recovery.hasUnsavedInput({ leaving: false }), false);
  endSession(); signIn({ ...session, id: 'later' }); await settle(); assert.equal(t.form(), null); await t.accept(); assert.equal(unsaved(), false);
  await t.open('Tests passed'); t.submit(); endSession(); signIn(session); await settle(); await t.fail(); assert.equal(t.field('name').value, 'Tests passed'); t.turn();
  // Another page asks first, and then drops it.
  await t.open('Tests failed'); t.A.nav('board'); t.$('[data-confirm-accept]').click(); t.A.openTask('BIR-079'); await t.open(); assert.equal(t.field('name').value, '');
});
