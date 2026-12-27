// src/features/activity/activity.js: the times and the list of a task's activity on its page.
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootApp, activityEntry, settle } = require('../../../support/dom.cjs');

/** The instant of such as `2026-12-22 09:30`, or `09:30:15`, in UTC, the zone of these pages. */
const at = time => Date.parse(`${time.replace(' ', 'T')}${time.length > 16 ? '' : ':00'}Z`);
const AGENT = { who: 'robin', name: 'Robin Vale', app: 'Claude Code' };
/** An event that Taylor logged, unless `values` say otherwise, and how many minutes it took. */
const event = (id, time, text, minutes, values) => activityEntry({ id, text, at: at(time), minutes, who: 'taylorwu', name: 'Taylor Wu', revision: 1, ...values });
const card = (id, time, text, minutes, values) => event(id, time, text, minutes, { kind: 'card', revision: null, ...values });

/** A task that was planned and built yesterday, and waits for its review since 16:40 today. */
const reviewed = () => [
  { place: 'queue', entries: [card('created', '2026-12-22 09:00', 'Created', { queued: 30 }), card('assigned', '2026-12-22 09:10', 'Assigned Robin Vale', {}, { kind: 'change' })] },
  { place: 'plan', entries: [event('planning', '2026-12-22 09:30', 'Planning started', { work: 40 }, AGENT), event('ready', '2026-12-22 10:10', 'Plan ready', { waiting: 50 }, AGENT)] },
  { place: 'build', entries: [
    card('progress', '2026-12-22 11:00', 'Moved to In Progress', { work: 5 }),
    event('coding', '2026-12-22 11:05', 'Implementation started', { work: 120, noActivity: 60 }, { ...AGENT, silentAt: at('2026-12-22 13:05') }),
    event('passed', '2026-12-22 14:05', 'Tests passed', { work: 10 }, { ...AGENT, note: '214 tests' }),
  ] },
  { place: 'review', entries: [event('result', '2026-12-23 16:40', 'Result ready', {}, { ...AGENT, running: 'waiting' })] },
];

/**
 * Each row of the list is 40 pixels tall. The list starts 100 pixels down the
 * page, whose view is 200 tall. `beside` the task it has such a view of its own.
 */
const ROW = 40, layout = beside => w => {
  const view = beside ? '.activity-scroll' : '.task-page', rowsIn = feed => [...feed?.children ?? []].filter(row => row.dataset.feedKey);
  if (beside) w.document.head.append(Object.assign(w.document.createElement('style'), { textContent: `${view} { overflow-y: auto }` }));
  w.Element.prototype.getBoundingClientRect = function () {
    const feed = w.document.querySelector('.activity-feed'), start = (beside ? 0 : 100) - (feed?.closest(view).scrollTop ?? 0), rows = rowsIn(feed), end = start + rows.length * ROW;
    const [top, bottom] = this.matches(view) ? [0, 200] : this === feed ? [start, end] : rows.includes(this) ? [0, 1].map(edge => start + (rows.indexOf(this) + edge) * ROW) : [0, 0];
    return { top, bottom, left: 0, right: 300, width: 300, height: bottom - top, x: 0, y: top };
  };
  Object.defineProperties(w.Element.prototype, {
    clientHeight: { configurable: true, get: () => 200 }, scrollTo: { value({ top }) { this.scrollTop = top; } },
    scrollHeight: { get() { const feed = this.querySelector('.activity-feed'); return feed ? (beside ? 0 : 100) + rowsIn(feed).length * ROW : 200; } },
  });
};

/** The page of a task with `activity`, on 23 December 2026 at 16:47:30, in UTC. */
function activityPage(activity, { comments = [], prepare, ...options } = {}) {
  const clock = { now: at('2026-12-23 16:47') + 30_000 };
  const t = bootApp({ route: 'task/BIR-079', actions: true, ...options, api: { serverNow: () => clock.now }, prepare(D, w) {
    D.timeZone = 'UTC';
    Object.assign(D.tasks.find(task => task.id === 'BIR-079'), { activity, comments: comments.map(([id, time]) => ({ id, who: 'blairq', ts: at(time), text: `Comment ${id}`, mentions: [], parentId: null, revision: 1 })) });
    prepare?.(D, w);
  } });
  const task = t.D.tasks.find(item => item.id === 'BIR-079'), rows = () => [...t.d.querySelectorAll('.activity-feed > *')];
  const row = key => rows().find(element => element.dataset.feedKey === key);
  const parts = ['.feed-time', '.feed-stage', '.feed-main', '.feed-waiting,.feed-queue', '.feed-work'];
  return {
    ...t, clock, task, row,
    keys: () => rows().map(element => element.dataset.feedKey),
    /** Each row as it reads, also to a screen reader: a time, a stage, what happened, and how long it took. */
    lines: () => rows().map(element => element.querySelector('h3,.comment-body-content')?.textContent ?? parts.map(part => element.querySelector(part)?.textContent.trim()).filter(Boolean).join(' | ')),
    toggle: id => row(`visit-${id}`).querySelector('.feed-toggle'),
    stage: name => [...t.d.querySelectorAll('.stage-lane')].find(lane => lane.firstElementChild.textContent === name),
    foldAll: () => t.d.querySelector('.feed-fold-all'),
    /** The server's answer changed the activity. */
    change(next) { task.activity = next; t.A.refreshTaskActivity(task.id); },
  };
}

test('the list has a row for each time in a stage, oldest first, and the latest one shows its events', () => {
  const t = activityPage(reviewed());
  assert.deepEqual(t.lines(), [
    'Yesterday',
    '09:00 | Created | Taylor Wu | 30m in queue',
    '09:30 | Plan | Plan ready | 50m waiting | Work 40m',
    '11:00 | Build | Tests passed 214 tests | Work 2h 15m',
    'Today',
    '16:40 | Review | Robin Vale via Claude Code | 7m waiting',
    '16:40 | Result ready',
  ]);
  assert.equal(t.toggle('progress').getAttribute('aria-label'), 'Build, 11:00');
  assert.deepEqual(['created', 'planning', 'progress', 'result'].map(id => t.toggle(id).getAttribute('aria-expanded')), ['false', 'false', 'false', 'true']);
});

test('a press on a row shows what happened in it, with the time of each event, who did it and where activity stopped', () => {
  const t = activityPage(reviewed());
  t.toggle('created').click(); t.toggle('progress').click();
  assert.deepEqual(t.lines().slice(1, 9), [
    '09:00 | Created | Taylor Wu | 30m in queue',
    '09:10 | Assigned Robin Vale',
    '09:30 | Plan | Plan ready | 50m waiting | Work 40m',
    '11:00 | Build | Taylor Wu | Work 2h 15m',
    '11:00 | Moved to In Progress | Work 5m',
    '11:05 | Implementation started Robin Vale via Claude Code | Work 2h',
    '13:05 | No activity | 1h',
    // Each event names only who isn't the one named last.
    '14:05 | Tests passed 214 tests | Work 10m',
  ]);
  assert.equal(t.row('visit-progress').querySelector('.feed-work').dataset.tip, 'Work 2h 15m · No activity 1h', 'the time without activity is in the tip of the time that counts');
  t.toggle('progress').click();
  assert.equal(t.toggle('progress').getAttribute('aria-expanded'), 'false'); assert.equal(t.row('event-coding'), undefined);
  // An open row names nobody that the open row above it names, and a time that only repeats its row's stays out.
  const alone = activityPage([{ place: 'plan', entries: [event('planning', '2026-12-23 09:00', 'Planning started', { work: 5 })] }, { place: 'build', entries: [event('coding', '2026-12-23 09:05', 'Implementation started', { work: 3 })] }]);
  alone.toggle('planning').click();
  assert.deepEqual(alone.lines(), ['Today', '09:00 | Plan | Taylor Wu | Work 5m', '09:00 | Planning started', '09:05 | Build | Work 3m', '09:05 | Implementation started']);
});

test('Expand all opens every row, and Collapse all closes them', () => {
  const t = activityPage(reviewed()), folded = t.keys().length;
  t.foldAll().click();
  assert.deepEqual(['created', 'planning', 'progress', 'result'].map(id => t.toggle(id).getAttribute('aria-expanded')), ['true', 'true', 'true', 'true']);
  assert.equal(t.foldAll().textContent, 'Collapse all'); t.foldAll().click();
  assert.equal(t.foldAll().textContent, 'Expand all'); assert.equal(t.keys().length, folded - 1, 'the latest row closes too');
  assert.equal(activityPage(reviewed().slice(0, 1)).foldAll(), null, 'one row needs no button for all');
});

test('what the person opened and closed stays as the activity changes, and only a new latest row opens by itself', () => {
  const t = activityPage(reviewed()), open = () => [...t.d.querySelectorAll('.feed-toggle[aria-expanded=true]')].map(button => button.getAttribute('aria-label'));
  t.toggle('progress').click(); t.toggle('result').click();
  assert.deepEqual(open(), ['Build, 11:00']);
  // Someone logs an event that came before what the open row began with, and one more after it closed.
  const [queue, plan, build, review] = reviewed();
  build.entries.unshift(event('early', '2026-12-22 10:55', 'Spike started', { work: 5 }));
  t.change([queue, plan, build, review]);
  assert.deepEqual(open(), ['Build, 10:55']);
  // That event goes again, and the task ships.
  t.change([...reviewed().slice(0, 3), { place: 'review', entries: [event('result', '2026-12-23 16:40', 'Result ready', { waiting: 5 }, AGENT)] }, { place: 'ship', entries: [event('merged', '2026-12-23 16:45', 'Merged', {}, { running: 'work', silentAt: at('2026-12-23 18:45') })] }]);
  assert.deepEqual(open(), ['Build, 11:00', 'Ship, 16:45']);
  // Another task's page begins as its own.
  t.A.nav('board'); t.A.openTask('BIR-064');
  assert.deepEqual(['bir-064-activity-1', 'bir-064-activity-3'].map(id => t.toggle(id).getAttribute('aria-expanded')), ['false', 'true']);
});

test('a row with more than 12 events shows the last 10 until the person asks for the earlier ones', () => {
  const events = count => [{ place: 'build', entries: Array.from({ length: count }, (_, index) => event(`e${index}`, `2026-12-23 10:${10 + index}`, `Step ${index}`, { work: 1 })) }];
  const t = activityPage(events(17)), earlier = () => t.row('earlier-e0')?.textContent;
  assert.deepEqual(t.keys().slice(0, 4), ['day-2026-12-23', 'visit-e0', 'earlier-e0', 'event-e7']);
  assert.equal(earlier(), 'Show 7 earlier events'); assert.match(t.lines()[1], /^10:10 \| Build/);
  t.change(events(18)); assert.equal(earlier(), 'Show 7 earlier events', 'an event that arrives pushes none away');
  t.row('earlier-e0').querySelector('button').click();
  assert.equal(earlier(), undefined); assert.equal(t.keys().filter(key => key.startsWith('event-')).length, 18);
  t.toggle('e0').click(); t.toggle('e0').click(); assert.equal(earlier(), 'Show 8 earlier events', 'a row that opens again shows the last ones');
  t.change([...events(18), { place: 'test', entries: [event('testing', '2026-12-23 10:40', 'Tests started')] }]); assert.equal(earlier(), 'Show 8 earlier events');
  t.foldAll().click(); assert.equal(earlier(), undefined, 'Expand all shows all of them');
  t.toggle('e0').click(); t.toggle('e0').click(); t.toggle('e0').click(); t.change(events(12)); t.toggle('e0').click();
  assert.equal(earlier(), undefined, 'and 12 always show');
});

test('comments stand where they were written, among the open rows and between the closed ones', () => {
  const comments = [['in-plan', '2026-12-22 09:45'], ['silent', '2026-12-22 13:30'], ['today', '2026-12-23 08:00'], ['last', '2026-12-23 16:46']];
  const t = activityPage(reviewed(), { comments });
  assert.deepEqual(t.keys(), ['day-2026-12-22', 'visit-created', 'visit-planning', 'comment-in-plan', 'visit-progress', 'comment-silent', 'day-2026-12-23', 'comment-today', 'visit-result', 'event-result', 'comment-last']);
  t.foldAll().click();
  const keys = t.keys(), place = key => keys.indexOf(key);
  assert.equal(place('comment-in-plan'), place('event-planning') + 1); assert.equal(place('comment-in-plan'), place('event-ready') - 1);
  assert.equal(place('comment-silent'), place('silence-coding') + 1); assert.equal(place('comment-silent'), place('event-passed') - 1);
});

test('rows stand in the order of their seconds: a comment comes before an event only known to the minute, and a silence after the changes before it', () => {
  const late = loggedAt => ({ loggedAt: at(loggedAt) });
  for (const [label, entries, comments, expected] of [
    ['a comment right after a move', [card('move', '2026-12-23 11:00:20', 'Moved to In Progress')], [['reply', '2026-12-23 11:00:21']], ['event-move', 'comment-reply']],
    ['a comment right before an event of the same minute', [event('now', '2026-12-23 11:00:20', 'Tests passed', {}, late('2026-12-23 11:00:20'))], [['ready', '2026-12-23 11:00:19']], ['comment-ready', 'event-now']],
    ['a comment within the minute that an event was given', [event('given', '2026-12-23 11:00', 'Tests passed', {}, late('2026-12-23 11:09:05'))], [['within', '2026-12-23 11:00:40'], ['after', '2026-12-23 11:01']], ['comment-within', 'event-given', 'comment-after']],
    ['a comment written after an event was logged within its own minute', [event('given', '2026-12-23 11:00', 'Tests passed', {}, late('2026-12-23 11:00:10'))], [['before', '2026-12-23 11:00:05'], ['after', '2026-12-23 11:00:20']], ['comment-before', 'event-given', 'comment-after']],
    ['also one with a second still to come', [event('given', '2026-12-23 11:00:30', 'Tests passed', {}, late('2026-12-23 11:00:10'))], [['after', '2026-12-23 11:00:20']], ['event-given', 'comment-after']],
    ['a change before the silence of the event before it', [
      event('coding', '2026-12-22 23:10', 'Implementation started', { work: 120, noActivity: 30 }, { silentAt: at('2026-12-23 01:10') }),
      card('file', '2026-12-22 23:40', 'Attached plan.html', {}, { kind: 'change' }), event('passed', '2026-12-23 01:40', 'Tests passed', { work: 5 }),
    ], [['night', '2026-12-23 00:30']], ['event-coding', 'event-file', 'day-2026-12-23', 'comment-night', 'silence-coding', 'event-passed']],
  ]) {
    const t = activityPage([{ place: 'queue', entries: [card('created', '2026-12-22 09:00', 'Created')] }, { place: 'build', entries: [event('first', '2026-12-22 23:00', 'Setup started', { work: 10 }), ...entries] }], { comments });
    assert.deepEqual(t.keys().slice(t.keys().indexOf('event-first') + 1).filter((key, index) => index || !key.startsWith('day-')), expected, label);
  }
});

test('a note shows in full where it opens, with its links: also the one that a task was done with', () => {
  const note = 'Keys came, see BIR-064 and https://example.com/keys', ended = card('ended', '2026-12-23 12:00', 'Unblocked and completed', {}, { note });
  const t = activityPage([{ place: 'build', entries: [event('coding', '2026-12-23 09:00', 'Implementation started', { work: 180 })] }, { place: 'done', entries: [ended] }]);
  const row = t.row('event-ended'), links = element => [...element.querySelectorAll('a')].map(link => [link.textContent, link.getAttribute('href')]);
  // The row over it has its name already.
  assert.deepEqual(t.lines().slice(-2), ['12:00 | Done | Taylor Wu', `12:00 | ${note}`]);
  assert.deepEqual(links(row), [['BIR-064', t.module('views/app/model.js').taskLink('BIR-064')], ['https://example.com/keys', 'https://example.com/keys']]);
  // A closed row is one line, which only opens.
  t.toggle('ended').click();
  assert.equal(t.lines().at(-1), `12:00 | Done | Taylor Wu ${note}`); assert.deepEqual(links(t.row('visit-ended')), []);
});

test('days say Today and Yesterday, then their date, with the year once it is another one', () => {
  const t = activityPage([{ place: 'queue', entries: [card('created', '2025-12-31 23:59', 'Created')] }, ...['2026-01-01', '2026-12-21', '2026-12-22', '2026-12-23'].map((day, index) => ({ place: 'build', entries: [event(`e${index}`, `${day} 00:00`, 'Implementation started')] }))]);
  assert.deepEqual([...t.d.querySelectorAll('.feed-day h3')].map(day => day.textContent), ['Wed, Dec 31, 2025', 'Thu, Jan 1', 'Mon, Dec 21', 'Yesterday', 'Today']);
});

test('a time tells its date, and when it was logged once that was later', () => {
  const t = activityPage([{ place: 'build', entries: [
    event('then', '2026-12-23 10:00', 'Implementation started', { work: 30 }, { loggedAt: at('2026-12-23 10:00') + 59_000 }),
    event('later', '2026-12-23 10:30', 'Tests passed', { work: 5 }, { loggedAt: at('2026-12-23 15:42') }),
    event('yesterday', '2026-12-22 23:50', 'Merged', { work: 5 }, { loggedAt: at('2026-12-23 08:10') }),
  ] }]);
  assert.deepEqual(['then', 'later', 'yesterday'].map(id => t.row(`event-${id}`).querySelector('time').dataset.tip), ['2026-12-23 10:00:00', '2026-12-23 10:30:00 · logged 15:42', '2026-12-22 23:50:00 · logged 2026-12-23 08:10:00']);
});

test('the chart has a lane for each stage on one clock, and the legend adds up all of them', () => {
  const [queue, plan, build] = reviewed();
  const t = activityPage([queue, plan, build,
    { place: 'plan', entries: [event('again', '2026-12-23 09:00', 'Plan changes requested', { work: 20 })] },
    { place: 'review', entries: [event('result', '2026-12-23 09:20', 'Result ready', {}, { ...AGENT, running: 'waiting' })] },
  ]);
  assert.equal(t.d.querySelector('.activity-legend').textContent, 'Work 3h 15m Waiting 8h 17m No activity 1h');
  const lanes = [...t.d.querySelectorAll('.stage-lane')], text = lane => lane.textContent.replace(/\s+/g, ' ').trim();
  // A stage's time is its work, or its waiting where that is all it had. Those ahead have no lane.
  assert.deepEqual(lanes.map(text), ['Plan 1h', 'Build 2h 15m', 'Review 7h 27m']); assert.equal(t.d.querySelector('.chart-axis > span').textContent, 'Ship');
  assert.equal(lanes[0].dataset.tip, 'Work 1h · Waiting 50m · 2 times');
  // A screen reader hears all of a stage at once, also what only its color or its tip says, and voice
  // control finds the stage by the words that show, which come first.
  assert.deepEqual(lanes.map(lane => lane.getAttribute('aria-label')), ['Plan 1h, Work 1h · Waiting 50m · 2 times', 'Build 2h 15m, Work 2h 15m · No activity 1h', 'Review 7h 27m, current stage, Waiting 7h 27m']);
  // From 09:30 to 16:47 a day later are 1877 minutes.
  const pieces = index => [...lanes[index].querySelectorAll('.stage-track i')].map(piece => [piece.className, piece.style.left, piece.style.width]);
  assert.deepEqual(pieces(1), [['is-work', '4.79%', 'max(3px, 6.66% - 1px)'], ['is-silent', '11.45%', 'max(3px, 3.2% - 1px)'], ['is-work', '14.65%', 'max(3px, 0.53% - 1px)']]);
  assert.deepEqual(pieces(2), [['is-waiting is-running', '76.19%', 'max(3px, 23.81% - 1px)']]);
  assert.deepEqual([...t.d.querySelectorAll('.chart-axis > div > span')].map(label => label.textContent), ['12:00', 'Dec 23', '12:00', 'Now']);
  assert.equal(activityPage(reviewed().slice(0, 1)).d.querySelector('.activity-chart'), null, 'a task that only waited in the queue has no chart');
});

test('a press on a stage opens every time in it, marks them and goes to the first, with its events', () => {
  const [queue, plan, build, review] = reviewed();
  const t = activityPage([queue, plan, build, { place: 'plan', entries: [event('again', '2026-12-23 09:00', 'Plan changes requested', { work: 20 })] }, review], { setup: layout() });
  t.stage('Plan').click();
  // Its row is the third of the list, and its two events after it end 300 pixels down the page.
  assert.equal(t.d.querySelector('.task-page').scrollTop, 100);
  for (const id of ['planning', 'again']) { assert.equal(t.toggle(id).getAttribute('aria-expanded'), 'true'); assert(t.row(`visit-${id}`).classList.contains('is-found')); }
  assert.equal(t.d.activeElement, t.toggle('planning')); assert.equal(t.toggle('progress').getAttribute('aria-expanded'), 'false');
});

test('while the page is open, the time of what runs goes on each minute, until its work stops counting', () => {
  const timers = [];
  const t = activityPage([{ place: 'build', entries: [event('coding', '2026-12-23 14:48', 'Implementation started', {}, { running: 'work', silentAt: at('2026-12-23 16:48') })] }], {
    setup: w => { w.setTimeout = (run, delay) => timers.push([run, delay]); w.clearTimeout = id => { delete timers[id - 1]; }; },
  });
  /** The next minute begins. */
  const minute = () => { t.clock.now += 60_000; for (const [run, delay] of timers.splice(0).filter(Boolean)) if (delay === 30_000) run(); };
  const row = t.row('visit-coding'), state = () => [t.lines()[1], t.d.querySelector('.activity-legend').textContent, [...row.classList].find(name => /^is-(work|silent)$/.test(name))];
  assert.deepEqual(state(), ['14:48 | Build | Taylor Wu | Work 1h 59m', 'Work 1h 59m', 'is-work']);
  minute(); assert.deepEqual(state(), ['14:48 | Build | Taylor Wu | Work 2h', 'Work 2h', 'is-work']);
  minute(); assert.deepEqual(state(), ['14:48 | Build | Taylor Wu | Work 2h', 'Work 2h No activity 1m', 'is-silent']);
  assert.equal(t.lines().at(-1), '16:48 | No activity | 1m'); assert.equal(t.row('visit-coding'), row, 'its row stays');
  t.change([{ place: 'done', entries: [card('done', '2026-12-23 16:49', 'Moved to Done')] }]);
  assert.equal(timers.filter(([, delay]) => delay === 30_000).length, 0, 'once nothing runs, nothing counts on');
});

test('people remove events only where they may: their own, or any as an admin, and never the card\'s own changes', () => {
  const removable = change => { const t = activityPage(reviewed(), { prepare: change }); t.foldAll().click(); return [...t.d.querySelectorAll('.feed-remove')].map(button => button.getAttribute('aria-label')); };
  assert.deepEqual(removable(), ['Remove Planning started, 09:30', 'Remove Plan ready, 10:10', 'Remove Implementation started, 11:05', 'Remove Tests passed, 14:05', 'Remove Result ready, 16:40']);
  const member = (id, permissions) => D => { D.session.userId = id; D.users.find(user => user.id === id).admin = false; D.projects[0].members.find(item => item.userId === id).permissions = permissions; };
  assert.equal(removable(member('robin', ['manage_board'])).length, 5); assert.deepEqual(removable(member('taylorwu', ['manage_board'])), []); assert.deepEqual(removable(member('robin', [])), []);
});

test('focus stays on what the person uses while the list changes, and goes to the button above once that is gone', () => {
  const t = activityPage(reviewed()); t.foldAll().click();
  const remove = id => t.row(`event-${id}`).querySelector('.feed-remove'), button = remove('passed');
  button.focus();
  const [queue, plan, build, review] = reviewed();
  build.entries[1].minutes.work = 60; t.change([queue, plan, build, review]);
  assert.equal(t.d.activeElement, button); assert.equal(remove('passed'), button);
  // The event is gone: its row takes the focus. On the × of the event above, the next press would remove that one too.
  build.entries.pop(); t.change([queue, plan, { ...build, entries: [...build.entries] }, review]);
  assert.equal(t.d.activeElement, t.toggle('progress'));
  const enter = repeat => { const press = new t.w.KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true }); t.d.activeElement.dispatchEvent(press); return !press.defaultPrevented; };
  assert.deepEqual([enter(true), enter(false)], [false, true], 'the Enter that removed it, still held, presses nothing');
  // Its whole row goes, and with it everything that stood there.
  remove('ready').focus(); t.change([queue, { place: 'build', entries: [card('progress', '2026-12-22 09:30', 'Moved to In Progress')] }]);
  assert.equal(t.d.activeElement, t.toggle('created'));
  // Above another one stands a comment, whose first button is hidden.
  const commented = activityPage(reviewed(), { comments: [['asked', '2026-12-22 10:05']] }); commented.foldAll().click();
  commented.row('event-ready').querySelector('.feed-remove').focus(); commented.change([queue, { ...plan, entries: plan.entries.slice(0, 1) }, review]);
  assert.equal(commented.d.activeElement, commented.row('comment-asked').querySelector('.reply-action'));
});

test('what the person looks at stays where it is on screen as the list above it changes', () => {
  const [queue, plan, build, review] = reviewed(), early = event('early', '2026-12-22 09:35', 'Spike started', { work: 5 });
  for (const [label, scrollTop, change, moved] of [
    ['reading further down, with an event more above', 300, () => [queue, { ...plan, entries: [plan.entries[0], early, plan.entries[1]] }, build, review], ROW],
    ['reading further down, with an event more below', 180, () => [queue, plan, build, { ...review, entries: [...review.entries, event('merged', '2026-12-23 16:45', 'Merged')] }], 0],
    ['reading further down, where the first event in view goes', 300, () => [queue, { ...plan, entries: [plan.entries[0]] }, build, review], -ROW],
    ['at the start of the list, with a day more above', 60, () => [{ place: 'queue', entries: [card('created', '2026-12-21 09:00', 'Created')] }, plan, build, review], 0],
  ]) {
    const t = activityPage(reviewed(), { setup: layout() }), page = t.d.querySelector('.task-page'); t.foldAll().click();
    page.scrollTop = scrollTop; t.change(change());
    assert.equal(page.scrollTop - scrollTop, moved, label);
  }
});

test('beside the task the list opens at its end and stays there, until the person reads further up or opens a row', () => {
  const [queue, plan, build, review] = reviewed(), more = { ...review, entries: [...review.entries, event('merged', '2026-12-23 16:45', 'Merged')] };
  let resized; const setup = w => { layout(true)(w); w.ResizeObserver = class { constructor(run) { this.run = run; } observe(element) { if (element.matches('.activity-scroll')) resized = this.run; } disconnect() {} }; };
  const t = activityPage(reviewed(), { setup }), list = t.d.querySelector('.activity-scroll'), end = () => t.keys().length * ROW - 200;
  // An element in jsdom keeps any scroll position, so the end is where a browser would stop.
  assert.equal(Math.min(list.scrollTop, end()), end());
  list.scrollTop = end(); t.change([queue, plan, build, more]); assert.equal(list.scrollTop, end(), 'what comes is in view');
  // The box under it grows with a longer comment.
  Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => 160 }); resized(); assert.equal(Math.min(list.scrollTop, end() + ROW), end() + ROW);
  list.scrollTop = 40; resized(); assert.equal(list.scrollTop, 40); t.change(reviewed()); assert.equal(list.scrollTop, 40);
  t.toggle('created').click(); assert.equal(list.scrollTop, 40, 'a row that opens stays, and the rows under it make room');
  // Under the task the page opens at its start.
  assert.equal(activityPage(reviewed(), { setup: layout() }).d.querySelector('.task-page').scrollTop, 0);
});

test('a page that turns from two columns into one, and back, shows the same part of the task', async () => {
  let resized, columns; const setup = w => {
    layout()(w); columns = w.document.head.appendChild(w.document.createElement('style'));
    w.ResizeObserver = class { constructor(run) { this.run = run; } observe(element) { if (element.matches('.activity-scroll')) resized = this.run; } disconnect() {} };
    turn(2);
  };
  const turn = count => { columns.textContent = count === 2 ? '.task-doc,.activity-scroll { overflow-y:scroll }' : ''; };
  const t = activityPage(reviewed(), { setup }), [page, doc] = ['.task-page', '.task-doc'].map(selector => t.d.querySelector(selector));
  const scroll = (side, top) => { side.scrollTop = top; side.dispatchEvent(new t.w.Event('scroll')); }, frame = w => new Promise(done => w.requestAnimationFrame(done));
  scroll(doc, 520); turn(1); t.w.dispatchEvent(new t.w.Event('resize')); assert.equal(page.scrollTop, 520);
  // Safari scrolls the task to its start as it turns, and says so before the page has settled.
  scroll(page, 480); turn(2); scroll(doc, 0); scroll(page, 0);
  // The sidebar opens and closes with no resize of the window.
  resized(); assert.equal(doc.scrollTop, 0); await frame(t.w); assert.equal(doc.scrollTop, 480);
});

test('a row opens under itself and closes up again, while the rows below make room and follow', async () => {
  const moves = [], motion = beside => w => { layout(beside)(w); w.Element.prototype.animate = function (frames, { duration }) { moves.push({ of: this.dataset.feedKey ?? `copy of ${this.className}`, frames, duration }); let end; const finished = new Promise(done => { end = done; }); return { finished, cancel() {}, end }; }; };
  const t = activityPage(reviewed(), { setup: motion(true), media: () => false }), scroller = t.d.querySelector('.activity-scroll'); scroller.scrollTop = 0; moves.length = 0;
  const move = of => moves.find(item => item.of === of);
  t.toggle('planning').click();
  assert.deepEqual(moves.map(({ of }) => of).filter(of => of?.startsWith('event-')), ['event-planning', 'event-ready']);
  // Its events come out from under it: they start as far up as the room for them is still closed, and none shows past the next row.
  assert.equal(move('event-ready').frames[0].opacity, 0); assert.match(move('event-ready').frames[1].clipPath, /^inset\(0 -24px 40\.0px\)$/); assert.equal(move('event-ready').frames.at(-1).transform, 'none');
  assert.equal(move('visit-progress').frames[0].transform, 'translateY(-80px)'); assert.equal(move('visit-planning'), undefined);
  assert.equal(t.d.querySelector('.feed-leaving'), null);
  moves.length = 0; t.toggle('planning').click();
  // They are gone at once. Copies of them, which nobody can reach, close up in their place.
  const layer = t.d.querySelector('.feed-leaving'); assert.equal(t.row('event-ready'), undefined);
  assert.deepEqual([layer.children.length, layer.inert, layer.getAttribute('aria-hidden'), layer.querySelectorAll('[data-feed-key],[id]').length], [2, true, 'true', 0]);
  assert.equal(move('visit-progress').frames[0].transform, 'translateY(80px)');
  // With reduced motion nothing moves.
  moves.length = 0; const still = activityPage(reviewed(), { setup: motion(true) }); still.toggle('planning').click();
  assert.deepEqual(moves.filter(({ of }) => of?.startsWith('event-')), []); assert.equal(still.d.querySelector('.feed-leaving'), null);
});

test('a block parts the stage that it happened in, and its row has the reason', () => {
  const blocked = [
    event('coding', '2026-12-23 09:00', 'Build started', { work: 60 }),
    card('stop', '2026-12-23 10:00', 'Blocked', { waiting: 120 }, { blockId: 'b1', block: 'start', note: 'Waiting for keys' }),
    card('assigned', '2026-12-23 11:00', 'Assigned Robin Vale', {}, { kind: 'change' }),
    card('go', '2026-12-23 12:00', 'Unblocked', { work: 30 }, { blockId: 'b1', block: 'end' }), event('pushed', '2026-12-23 12:30', 'Commit pushed', { work: 15 }),
  ];
  const t = activityPage([{ place: 'build', entries: blocked }]);
  assert.deepEqual(t.lines().slice(1, 4), ['09:00 | Build | Build started | Work 1h', '10:00 | Blocked | Taylor Wu Waiting for keys | 2h waiting', '12:00 | Build | Work 45m']);
  assert(t.row('visit-stop').classList.contains('is-blocked')); assert.equal(t.row('visit-stop').querySelector('.feed-node svg') !== null, true);
  t.toggle('stop').click(); assert.deepEqual(t.lines().slice(2, 5), ['10:00 | Blocked | Taylor Wu | 2h waiting', '10:00 | Waiting for keys', '11:00 | Assigned Robin Vale']);
  // The stage leads to the times in it, not to the block.
  t.toggle('stop').click(); t.stage('Build').click();
  assert.deepEqual(['coding', 'stop', 'go'].map(id => t.toggle(id).getAttribute('aria-expanded')), ['true', 'false', 'true']);
  assert.equal(t.stage('Build').dataset.tip, 'Work 1h 45m · Waiting 2h', 'which still counts all of it');
});

test('while a comment is edited, the list changes around it, and its caret stays', () => {
  const t = activityPage(reviewed(), { comments: [['mine', '2026-12-23 08:00'], ['other', '2026-12-23 09:00']], prepare: D => { D.session.userId = 'blairq'; } });
  t.A.editComment('BIR-079', 'mine');
  const field = t.d.getElementById('cmtIn'); field.value = 'Half an edit'; field.dispatchEvent(new t.w.Event('input', { bubbles: true })); field.setSelectionRange(4, 4);
  const [queue, plan, build] = reviewed(); t.change([queue, plan, build]);
  t.task.comments.pop(); t.A.refreshTaskActivity('BIR-079', { comments: true });
  assert.equal(t.row('comment-other'), undefined);
  assert.equal(t.d.activeElement, field); assert.equal(field.value, 'Half an edit'); assert.equal(field.selectionStart, 4);
});

test('Load older comments hands its focus to the first comment when no button stands above it', async () => {
  const comment = (id, time) => ({ id, authorId: 'blairq', authorName: 'Blair', rootId: id, content: id, mentions: [], createdAt: at(time) / 1000, revision: 1 });
  const t = bootApp({ route: 'task/BIR-079', actions: true, api: {
    comments: async (_id, { cursor }) => cursor ? { items: [comment('older', '2026-12-22 09:00')], nextCursor: null } : { items: [comment('newer', '2026-12-23 09:00')], nextCursor: 'more' },
    taskActivity: async () => ({ visits: [{ place: 'queue', entries: [{ card: { id: 'created', eventType: 'task.created', createdAt: at('2026-12-22 08:00') / 1000 }, running: 'queued' }] }] }),
  }, prepare(D) { Object.assign(D.tasks.find(task => task.id === 'BIR-079'), { activity: [], comments: [] }); } });
  await settle(); const more = t.d.querySelector('[data-action=loadOlderComments]'); more.focus(); more.click(); await settle();
  assert.equal(t.d.activeElement.dataset.comment, 'older');
});

test('Retry reads the activity again and hands its focus to what came', async () => {
  let visits = null;
  const t = bootApp({ route: 'task/BIR-079', actions: true, api: {
    comments: async () => ({ items: [], nextCursor: null }),
    taskActivity: async () => { if (!visits) throw new Error('unreachable'); return { visits }; },
  }, prepare(D) { D.tasks.find(task => task.id === 'BIR-079').activity = []; } });
  const notice = () => t.d.querySelector('.activity-summary .access-note')?.textContent, retry = () => t.d.querySelector('[data-action=retryTaskActivity]');
  await settle(); assert.equal(notice(), 'Could not load activity. Retry');
  retry().focus(); retry().click(); assert.equal(notice(), 'Loading activity…');
  await settle(); assert.equal(notice(), 'Could not load activity. Retry'); assert.equal(t.d.activeElement, retry(), 'it failed again');
  visits = [{ place: 'plan', entries: [{ event: { id: 'planning', name: 'Plan started', note: '', at: 1_766_480_400, loggedAt: 1_766_480_400, authorId: 'robin', authorName: 'Robin Vale', revision: 1 } }] }];
  retry().click(); await settle();
  assert.equal(notice(), undefined); assert.equal(t.d.activeElement, t.d.querySelector('[data-stage=plan]'));
});

test('a link to a block that is resolved opens the row that it happened in and gives it focus', () => {
  let facade;
  const [queue, , build] = reviewed(); build.entries.splice(1, 0, card('blocked', '2026-12-22 11:02', 'Blocked', {}, { blockId: 'block-1', note: 'Waiting for keys' }));
  // So many events that the block would wait behind "Show earlier events".
  build.entries.push(...Array.from({ length: 12 }, (_, index) => event(`step${index}`, `2026-12-22 14:${10 + index}`, 'Commit pushed', { work: 1 })));
  const t = activityPage([queue, build, { place: 'done', entries: [card('done', '2026-12-22 15:00', 'Moved to Done')] }], {
    prepare: (_D, w) => { const { bind } = w.OneloopCollaboration; w.OneloopCollaboration.bind = (app, value) => { facade = value; return bind(app, value); }; },
  });
  assert.equal(t.row('event-blocked'), undefined);
  facade.showTarget({ blockId: 'block-1' });
  assert.equal(t.d.activeElement, t.row('event-blocked')); assert(t.d.activeElement.classList.contains('is-found'));
  assert.equal(t.row('earlier-progress').textContent, 'Show 1 earlier event');
});
