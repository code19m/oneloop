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

/** Each row of the list is 40 pixels tall. The list starts 100 pixels down the page, whose view is 200 tall. */
const ROW = 40, layout = w => {
  w.Element.prototype.getBoundingClientRect = function () {
    const feed = w.document.querySelector('.activity-feed'), start = 100 - (feed?.closest('.task-page').scrollTop ?? 0), end = start + (feed?.children.length ?? 0) * ROW;
    const [top, bottom] = this.matches('.task-page') ? [0, 200] : this === feed ? [start, end] : this.matches('.comment-composer-home') ? [end, end + 100]
      : this.parentElement === feed ? [0, 1].map(edge => start + ([...feed.children].indexOf(this) + edge) * ROW) : [0, 0];
    return { top, bottom, left: 0, right: 300, width: 300, height: bottom - top, x: 0, y: top };
  };
  Object.defineProperties(w.Element.prototype, { clientHeight: { get: () => 200 }, scrollHeight: { get: () => 2000 }, scrollTo: { value({ top }) { this.scrollTop = top; } } });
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
  const parts = ['.feed-stage', '.feed-time', '.feed-main', '.feed-work,.feed-queue', '.waiting-time'];
  return {
    ...t, clock, task, row,
    keys: () => rows().map(element => element.dataset.feedKey),
    /** Each row as it reads, also to a screen reader: a stage, a time, what happened, and how long it took. */
    lines: () => rows().map(element => element.querySelector('h3,.comment-body-content')?.textContent ?? parts.map(part => element.querySelector(part)?.textContent.trim()).filter(Boolean).join(' | ')),
    toggle: id => row(`visit-${id}`).querySelector('.feed-toggle'),
    stage: name => [...t.d.querySelectorAll('.stage-cell')].find(cell => cell.querySelector('.stage-label > span').textContent === name),
    foldAll: () => t.d.querySelector('.feed-fold-all'),
    /** The server's answer changed the activity. */
    change(next) { task.activity = next; t.A.refreshTaskActivity(task.id); },
  };
}

test('the list has a row for each time in a stage, oldest first, and the latest one shows its events', () => {
  const t = activityPage(reviewed());
  assert.deepEqual(t.lines(), [
    'Yesterday',
    'Created | 09:00 | Taylor Wu | In queue 30m',
    'Plan | 09:30 | Plan ready | Work 40m | Waiting 50m',
    'Build | 11:00 | Tests passed 214 tests No activity 1h | Work 2h 15m',
    'Today',
    'Review | Robin Vale via Claude Code | Waiting 7m',
    '16:40 | Result ready',
  ]);
  assert.equal(t.toggle('progress').getAttribute('aria-label'), 'Build, 11:00');
  assert.deepEqual(['created', 'planning', 'progress', 'result'].map(id => t.toggle(id).getAttribute('aria-expanded')), ['false', 'false', 'false', 'true']);
});

test('a press on a row shows what happened in it, with the time of each event, who did it and where activity stopped', () => {
  const t = activityPage(reviewed());
  t.toggle('created').click(); t.toggle('progress').click();
  assert.deepEqual(t.lines().slice(1, 9), [
    'Created | 09:00 | Taylor Wu | In queue 30m',
    '09:10 | Assigned Robin Vale',
    'Plan | 09:30 | Plan ready | Work 40m | Waiting 50m',
    // Its first event says when it began, and each event only who isn't the one that its row names.
    'Build | Taylor Wu No activity 1h | Work 2h 15m',
    '11:00 | Moved to In Progress | Work 5m',
    '11:05 | Implementation started Robin Vale via Claude Code | Work 2h',
    '13:05 | No activity | 1h',
    '14:05 | Tests passed 214 tests Robin Vale via Claude Code | Work 10m',
  ]);
  t.toggle('progress').click();
  assert.equal(t.toggle('progress').getAttribute('aria-expanded'), 'false'); assert.equal(t.row('event-coding'), undefined);
  assert.equal(t.d.querySelector('.activity-feed').classList.contains('has-waiting'), true, 'waiting times have their column');
  // An open row names nobody that the open row above it names, and a time that only repeats its row's stays out.
  const alone = activityPage([{ place: 'plan', entries: [event('planning', '2026-12-23 09:00', 'Planning started', { work: 5 })] }, { place: 'build', entries: [event('coding', '2026-12-23 09:05', 'Implementation started', { work: 3 })] }]);
  alone.toggle('planning').click();
  assert.deepEqual(alone.lines(), ['Today', 'Plan | Taylor Wu | Work 5m', '09:00 | Planning started', 'Build | Work 3m', '09:05 | Implementation started']);
  assert.equal(alone.d.querySelector('.activity-feed').classList.contains('has-waiting'), false);
  alone.change(reviewed()); assert.equal(alone.d.querySelector('.activity-feed').classList.contains('has-waiting'), true, 'also once the first one comes');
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
  assert.equal(earlier(), 'Show 7 earlier events'); assert.match(t.lines()[1], /^Build \| 10:10/, 'the row says when it began while its first event is hidden');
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
  assert.deepEqual(t.lines().slice(-2), ['Done | Taylor Wu', `12:00 | Unblocked and completed ${note}`]);
  assert.deepEqual(links(row), [['BIR-064', t.module('views/app/model.js').taskLink('BIR-064')], ['https://example.com/keys', 'https://example.com/keys']]);
  // A closed row is one line, which only opens.
  t.toggle('ended').click();
  assert.equal(t.lines().at(-1), `Done | 12:00 | Taylor Wu ${note}`); assert.deepEqual(links(t.row('visit-ended')), []);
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

test('the strip compares the stages on one scale, and the legend adds up all of them', () => {
  const [queue, plan, build] = reviewed();
  const t = activityPage([queue, plan, build,
    { place: 'plan', entries: [event('again', '2026-12-23 09:00', 'Plan changes requested', { work: 20 })] },
    { place: 'review', entries: [event('result', '2026-12-23 09:20', 'Result ready', {}, { ...AGENT, running: 'waiting' })] },
  ]);
  assert.equal(t.d.querySelector('.activity-legend').textContent, 'Work 3h 15m Waiting 8h 17m No activity 1h');
  const cell = name => t.stage(name), text = name => cell(name).textContent.replace(/\s+/g, ' ').trim(), bar = name => [...cell(name).querySelectorAll('.stage-bar i')].map(part => [part.className, parseFloat(part.style.flexBasis)]);
  assert.equal(text('Plan'), 'Plan 2× 1h Waiting 50m'); assert.equal(cell('Plan').dataset.tip, 'Work 1h · Waiting 50m · 2 times');
  // A screen reader hears all of a stage at once, also what only its color or its tip says.
  assert.deepEqual(['Plan', 'Build', 'Review'].map(name => cell(name).getAttribute('aria-label')), ['Plan, Work 1h · Waiting 50m · 2 times', 'Build, Work 2h 15m · No activity 1h', 'Review, current stage, Waiting 7h 27m']);
  // Review is the longest, with 447 minutes.
  assert.deepEqual(bar('Review'), [['is-waiting', 100]]); assert.deepEqual(bar('Build'), [['is-work', 30.2], ['is-silent', 13.42]]);
  assert.deepEqual(['Test', 'Ship'].map(name => [cell(name).tagName, text(name)]), [['DIV', 'Test'], ['DIV', 'Ship']], 'a stage that the task was never in opens nothing');
  assert.equal(activityPage(reviewed().slice(0, 1)).d.querySelector('.activity-stages'), null, 'a task that only waited in the queue has no strip');
});

test('a press on a stage opens every time in it, marks them and goes to the first, with its events', () => {
  const [queue, plan, build, review] = reviewed();
  const t = activityPage([queue, plan, build, { place: 'plan', entries: [event('again', '2026-12-23 09:00', 'Plan changes requested', { work: 20 })] }, review], { setup: layout });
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
  assert.deepEqual(state(), ['Build | Taylor Wu | Work 1h 59m', 'Work 1h 59m', 'is-work']);
  minute(); assert.deepEqual(state(), ['Build | Taylor Wu | Work 2h', 'Work 2h', 'is-work']);
  minute(); assert.deepEqual(state(), ['Build | Taylor Wu No activity 1m | Work 2h', 'Work 2h No activity 1m', 'is-silent']);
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
  for (const [label, scrollTop, writes, change, moved] of [
    ['reading further down, with an event more above', 300, false, () => [queue, { ...plan, entries: [plan.entries[0], early, plan.entries[1]] }, build, review], ROW],
    ['reading further down, with an event more below', 180, false, () => [queue, plan, build, { ...review, entries: [...review.entries, event('merged', '2026-12-23 16:45', 'Merged')] }], 0],
    ['reading further down, where the first event in view goes', 300, false, () => [queue, { ...plan, entries: [plan.entries[0]] }, build, review], -ROW],
    ['at the start of the list, with a day more above', 60, false, () => [{ place: 'queue', entries: [card('created', '2026-12-21 09:00', 'Created')] }, plan, build, review], 0],
    ['writing in the comment box', 500, true, () => [queue, plan, build, { ...review, entries: [...review.entries, event('merged', '2026-12-23 16:45', 'Merged')] }], ROW],
    ['writing in a comment box that is out of view', 60, true, () => [queue, plan, build, { ...review, entries: [...review.entries, event('merged', '2026-12-23 16:45', 'Merged')] }], 0],
  ]) {
    const t = activityPage(reviewed(), { setup: layout }), page = t.d.querySelector('.task-page'); t.foldAll().click();
    if (writes) t.d.getElementById('cmtIn').focus();
    page.scrollTop = scrollTop; t.change(change());
    assert.equal(page.scrollTop - scrollTop, moved, label);
  }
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
  facade.target({ blockId: 'block-1' }); t.A.refresh();
  assert.equal(t.d.activeElement, t.row('event-blocked')); assert(t.d.activeElement.classList.contains('is-found'));
  assert.equal(t.row('earlier-progress').textContent, 'Show 1 earlier event');
});
