// views/app/event-form.js: the form that logs an event in the place of a task's comment box.
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootApp, settle } = require('../../support/dom.cjs');

const NAMES = [
  { title: 'Plan', names: [{ name: 'Plan started', effect: 'Starts Plan', starts: 'plan' }] },
  { title: 'Test', names: [{ name: 'Tests started', effect: 'Starts Test', starts: 'test' }, { name: 'Tests passed' }, { name: 'Tests failed', failed: true }] },
  { title: 'Waiting', names: [{ name: 'Waiting for access', effect: 'Starts waiting', starts: 'waiting' }] },
];
/** An instant of these pages, in Unix seconds. Their time zone is five hours ahead of UTC. */
const at = time => Date.parse(`${time.replace(' ', 'T')}:00+05:00`) / 1000;
/** An event as the server sends it. */
const logged = (id, name, time, values) => ({ id, projectId: 'p1', taskId: 'bir-079', name, note: '', at: at(time), loggedAt: at(time), authorId: 'taylorwu', authorName: 'Taylor Wu', revision: 1, ...values });

/**
 * The page of BIR-079, which was created on 22 December 2026 at 09:00 and is
 * in its tests since 16:00 on the 23rd. It is 16:47:30 now. `values` change
 * the task.
 */
function eventPage(values = {}, { prepare, api, ...options } = {}) {
  const server = { entries: [{ event: logged('tests', 'Tests started', '2026-12-23 16:00'), silentAt: at('2026-12-23 18:00'), running: 'work' }], comments: [] };
  const t = bootApp({ route: 'task/BIR-079', actions: true, ...options, api: {
    serverNow: () => at('2026-12-23 16:47') * 1000 + 30_000, eventNames: async () => NAMES,
    comments: async () => ({ items: server.comments, nextCursor: null }), taskActivity: async () => ({ visits: [{ place: 'test', entries: server.entries }] }), ...api,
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
    /** Open the form, and with `name` choose it. */
    async open(name) { $('.comment-box .event-switch').click(); await settle(); if (name) { page.type(field('name'), name); page.key('Enter'); } },
    submit: () => $('.event-form [type=submit]').click(),
    /** The server logs the event of the last command. */
    async accept(id = 'new') {
      const { payload } = t.commands.at(-1), event = logged(id, payload.event, '2026-12-23 16:47', { note: payload.note, ...(payload.at ? { at: payload.at } : {}) });
      server.entries = [...server.entries, { event }];
      t.commands.at(-1).resolve({ entities: [{ entityType: 'taskEvent', ...event }], events: [{}] }); await settle(); await settle();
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
  t.submit();
  assert.deepEqual([t.commands[0].operation, t.commands[0].payload], ['task.event.log', { taskId: 'bir-079', event: 'Tests passed', note: '214 tests' }]);
  assert(t.field('name').readOnly && t.field('note').readOnly && t.$('.event-chip').disabled && t.$('.event-form [type=submit]').disabled);
  t.form().requestSubmit(); assert.equal(t.commands.length, 1);
  await t.accept();
  const row = t.$('[data-feed-key="event-new"]'); assert.match(row.textContent, /Tests passed 214 tests/); assert(row.classList.contains('is-found'));
  assert.equal(t.form(), null); assert.equal(t.$('.comment-box').hidden, false); assert.equal(t.d.activeElement, t.$('.comment-box .event-switch'));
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
  const now = { time: '', chip: 'Now', at: undefined };
  for (const { day, time, chip = time, at: instant, error } of [
    now,
    { time: '16:00', at: '2026-12-23 16:00' },
    { time: '0905', chip: '09:05', at: '2026-12-23 09:05' },
    { time: '8:05', chip: '08:05', at: '2026-12-23 08:05' },
    { time: '16:47', at: '2026-12-23 16:47' },
    { time: '16:48', error: 'Time can’t be in the future.' },
    { day: '2026-12-22', time: '09:00', chip: 'Dec 22, 09:00', at: '2026-12-22 09:00' },
    { day: '2026-12-22', time: '08:59', chip: 'Dec 22, 08:59', error: 'Time can’t be before the task was created.' },
    { time: '24:00', error: 'Enter a time such as 14:30.' },
  ]) {
    const t = eventPage(), label = `${day ?? ''} ${time}`; await t.open('Tests passed');
    if (time) {
      t.$('.event-chip').click(); assert.equal(t.d.activeElement, t.field('time')); assert.equal(t.field('time').value, '16:47');
      if (day) { const date = t.$('#event-day-input'); t.type(date, day); date.blur(); }
      t.type(t.field('time'), time);
    }
    t.submit();
    assert.equal(t.chip(), chip, label);
    if (error) {
      assert.equal(t.commands.length, 0, label); assert.equal(t.$('.event-when').hidden, false);
      assert.equal(t.$('.event-when .ferr').textContent, error); assert.equal(t.d.activeElement, t.field('time')); assert.equal(t.field('time').getAttribute('aria-invalid'), 'true');
      t.$('.event-now').click(); assert.equal(t.chip(), 'Now'); t.submit();
    }
    assert.equal(t.commands[0].payload.at, instant && at(instant), label);
  }
});

test('Enter and Escape close the time, and a press elsewhere closes what is open', async () => {
  const t = eventPage(); await t.open('Tests passed'); t.$('.event-chip').click();
  t.type(t.field('time'), '1500'); t.key('Enter');
  assert.equal(t.$('.event-when').hidden, true); assert.equal(t.chip(), '15:00'); assert.equal(t.d.activeElement, t.$('.event-chip')); assert.equal(t.commands.length, 0);
  t.$('.event-chip').click(); t.key('Escape'); assert.equal(t.$('.event-when').hidden, true); assert(t.form());
  t.$('.event-chip').click(); t.$('.tp-title').dispatchEvent(new t.w.MouseEvent('mousedown', { bubbles: true })); assert.equal(t.$('.event-when').hidden, true);
  t.field('name').click(); assert(t.offered());
  const inside = new t.w.MouseEvent('mousedown', { bubbles: true, cancelable: true }); t.$('.event-option').dispatchEvent(inside); assert(inside.defaultPrevented, 'the name keeps focus'); assert(t.offered());
});

test('on a finished task an event starts nothing, unless it happened before the task was done', async () => {
  const t = eventPage({ completedAt: at('2026-12-23 12:00') * 1000 }); await t.open('Tests started');
  assert.equal(t.effect(), '');
  t.$('.event-chip').click(); t.type(t.field('time'), '12:00'); t.key('Enter'); assert.equal(t.effect(), 'Starts Test');
  t.type(t.field('name'), 'Load test started'); t.key('Enter'); assert.equal(t.effect(), 'EffectStarts nothing');
  t.$('#select-event-starts').click(); [...t.d.querySelectorAll('#select-event-starts-list .pop-opt')].at(3).click();
  t.$('.event-chip').click(); t.$('.event-now').click(); assert.equal(t.effect(), '');
  t.submit(); assert.deepEqual(t.commands[0].payload, { taskId: 'bir-079', event: 'Load test started', note: '' });
});

test('names that can\'t load say so and load on Retry, and a name typed meanwhile can still be logged', async () => {
  let fails = true;
  const t = eventPage({}, { api: { eventNames: async () => { if (fails) throw new Error('Unavailable'); return NAMES; } } }); await t.open();
  assert.match(t.$('.event-names-state').textContent, /Could not load events/);
  t.type(t.field('name'), 'tests passed'); await settle(); assert.deepEqual(t.offered(), ['Use “tests passed”']);
  fails = false; t.$('.event-names-state button').click(); await settle();
  assert.equal(t.$('.event-names-state'), null); assert.deepEqual(t.offered(), ['Tests passed']); assert.equal(t.d.activeElement, t.field('name'));
});

test('an event that could not be logged stays in the form, which can send it again', async () => {
  const t = eventPage(); await t.open('Tests passed'); t.type(t.field('note'), '214 tests'); t.submit();
  t.commands[0].reject(new t.w.TestApiError('Unable to reach oneloop', { code: 'network_error', uncertain: true })); await settle();
  assert.equal(t.field('note').value, '214 tests'); assert.equal(t.field('note').readOnly, false); assert.match(t.$('#toast-region').textContent, /Connection lost/);
  t.submit(); assert.deepEqual(t.commands[1].payload, t.commands[0].payload); assert.equal(t.commands[1].idempotencyKey, t.commands[0].idempotencyKey, 'the server can\'t log it twice');
  await t.accept(); assert.equal(t.form(), null);
});

test('a double-click on Log event does not cancel the form that opens under it', async () => {
  const t = eventPage(); await t.open();
  const cancel = detail => t.$('.event-form .event-switch').dispatchEvent(new t.w.MouseEvent('click', { bubbles: true, detail }));
  cancel(2); assert(t.form()); cancel(1); assert.equal(t.form(), null);
});

test('a live update leaves the event being typed alone, and it goes with the right to change the board', async () => {
  const t = eventPage(); await t.open(); const field = t.field('name'); t.type(field, 'Tests pa'); field.setSelectionRange(2, 4);
  t.server.entries = [...t.server.entries, { event: logged('elsewhere', 'Tests failed', '2026-12-23 16:40', { failed: true }) }];
  await t.w.OneloopCollaboration.loadTaskPage('BIR-079');
  assert(t.$('[data-feed-key="event-elsewhere"]')); assert.equal(t.d.activeElement, field); assert.equal(field.value, 'Tests pa'); assert.deepEqual([field.selectionStart, field.selectionEnd], [2, 4]); assert(t.offered());
  // The page draws anew with the same form.
  t.A.refresh(); assert.equal(t.field('name').value, 'Tests pa'); assert.equal(t.d.activeElement, t.field('name'));
  t.D.users.find(user => user.id === 'taylorwu').admin = false; t.D.projects[0].members.find(member => member.userId === 'taylorwu').permissions = []; t.A.refresh();
  assert.equal(t.form(), null); assert.equal(t.$('.comment-box').hidden, false); assert.equal(t.$('.event-switch'), null, 'someone who only reads the board logs nothing');
});

test('an event typed but not logged asks before it is lost, and comes back after its writer signs in again', async () => {
  const t = eventPage(), unsaved = () => t.w.Recovery.hasUnsavedInput(); await t.open();
  assert.equal(unsaved(), false, 'an empty form');
  t.type(t.field('name'), 'Load test started'); t.key('Enter'); t.type(t.field('note'), 'k6'); t.$('#select-event-starts').click(); [...t.d.querySelectorAll('#select-event-starts-list .pop-opt')].at(3).click();
  t.$('.event-chip').click(); t.type(t.field('time'), '15:00'); t.key('Enter');
  assert.equal(unsaved(), true);
  const { session } = t.D, signIn = next => { t.D.session = next; t.runtime.publish({ type: 'auth', session: next }); t.w.Recovery.sessionChanged(next); t.A.refresh(); };
  const endSession = () => { t.w.Recovery.sessionExpired(); signIn(null); };
  endSession(); assert.equal(t.form(), null);
  signIn({ ...session, id: 'again' }); await settle();
  assert.deepEqual([t.field('name').value, t.field('note').value, t.effect(), t.chip()], ['Load test started', 'k6', 'EffectStarts Test', '15:00']);
  endSession(); signIn({ ...session, id: 'other', userId: 'robin' }); await settle(); assert.equal(t.form(), null, 'someone else never sees it');
  signIn(session); await settle(); assert.equal(t.form(), null, 'and it is gone then');
  // On its way, it is no longer only here. Another page asks first, and then drops it.
  await t.open('Tests passed'); t.submit(); assert.equal(t.w.Recovery.hasUnsavedInput({ leaving: false }), false); await t.accept();
  await t.open('Tests failed'); t.A.nav('board'); t.$('[data-confirm-accept]').click(); t.A.openTask('BIR-079'); await t.open(); assert.equal(t.field('name').value, '');
});
