// Regenerates the product screenshots in docs/src/assets/screenshots/.
//
//   cargo test --locked --all-targets --no-run
//   node e2e/screenshots.mjs
//
// The script seeds a fictional team project through the real CLI and HTTP API
// into a disposable data directory under target/screenshots/, then moves the
// seeded timestamps into the past so the history reads like two weeks of work.
// It serves the result on a local port, captures the Board, Search, the Roadmap,
// a task page and an HTML file in Chromium, and stops the server. Dates are
// relative to today, so the pictures always look current. pngquant and oxipng
// compress the images when they are installed.
//
// It runs target/debug/oneloop, as the journeys do; a debug build serves the web
// client from disk. Set ONELOOP_TEST_BINARY to use another build. CI does not run
// this script.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, request } from '@playwright/test';
import { attachFile, cli, command, serve, stopServer } from './support/server.mjs';

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const binary = process.env.ONELOOP_TEST_BINARY
  ? resolve(process.env.ONELOOP_TEST_BINARY)
  : join(repository, 'target', 'debug', 'oneloop');
const dataDir = join(repository, 'target', 'screenshots', 'data');
const output = join(repository, 'docs', 'src', 'assets', 'screenshots');
const PORTS = [19950, 19951, 19952, 19953, 19954];
const VIEWPORT = { width: 1440, height: 900 };

// ---------------------------------------------------------------------------
// The story: Harbor, a five-person team redesigning a mobile banking app.

const people = {
  maya: { name: 'Maya Lindqvist', admin: true }, // Product lead; the screenshots show her view.
  daniel: { name: 'Daniel Okafor' },
  priya: { name: 'Priya Raman' },
  kenji: { name: 'Kenji Watanabe' },
  sofia: { name: 'Sofía Marín' },
};

const tracks = [
  { key: 'design', name: 'Design' },
  { key: 'mobile', name: 'Mobile apps' },
  { key: 'platform', name: 'Platform' },
];

// Start and end are days from today. A `done` epic is completed after its tasks.
const epics = [
  { key: 'system', track: 'design', title: 'Design system 2.0', start: -30, end: -5, done: true,
    description: 'Tokens, type scale and icons shared by both apps.' },
  { key: 'onboarding', track: 'design', title: 'Onboarding redesign', start: -12, end: 16,
    description: 'A shorter sign-up with identity checks up front.' },
  { key: 'home', track: 'mobile', title: 'Accounts home', start: -18, end: 10,
    description: 'The new first screen: balances, recent activity and quick actions.' },
  { key: 'cards', track: 'mobile', title: 'Card controls', start: 6, end: 34,
    description: 'Freeze cards, set limits and manage online payments.' },
  { key: 'payments', track: 'platform', title: 'Payments API v2', start: -24, end: 8,
    description: 'Faster transfers with idempotent requests and payee search.' },
  { key: 'push', track: 'platform', title: 'Push notifications', start: 12, end: 40,
    description: 'Real-time alerts for payments and card activity.' },
];

const milestones = [
  { title: 'Private beta', day: 14, description: 'Two hundred customers on the beta builds.' },
  { title: 'Public launch', day: 45, description: 'The redesign ships to everyone.' },
];

const featured = 'Balance cards carousel';
const blocked = 'Instant transfer confirmation sheet';
const measured = 'Payee search with fuzzy matching';

// Listed in their order within each column, from the top. The Planning tasks
// are added later than the rest. A task is on its epic's track, or on `track`
// without an epic. `status` is where each task ends up; a deadline is in days
// from today; `started` and `finished` are how many days ago work on it
// started and ended; `checklist` has the task's steps and how many of them are
// done.
const tasks = [
  { title: 'Typography and spacing tokens', epic: 'system', status: 'done', assignees: ['priya'], finished: 14 },
  { title: 'Icon set export for iOS and Android', epic: 'system', status: 'done', assignees: ['priya'], finished: 9 },
  { title: 'Rate limiting on the payments gateway', track: 'platform', status: 'done', assignees: ['kenji'], finished: 11 },
  { title: 'Skeleton loading states', epic: 'home', status: 'done', assignees: ['daniel'], finished: 7 },
  { title: 'Phone number verification', epic: 'onboarding', status: 'done', assignees: ['sofia'], finished: 4 },
  { title: featured, epic: 'home', status: 'in_progress', assignees: ['daniel'], deadline: 3, started: 8,
    description: 'Swipeable balance cards at the top of the accounts home, one per account. The next card '
      + 'peeks in from the edge, and tapping a card opens the account. Three cards for the beta; the rest '
      + 'go behind All accounts.',
    checklist: { done: 4, steps: ['Next card peeks in from the edge', 'Tap a card to open the account',
      'Fit balances over 1,000,000', 'Build on TestFlight', 'Snapshot tests pass'] } },
  { title: blocked, epic: 'payments', status: 'in_progress', assignees: ['sofia'], started: 6,
    description: 'The sheet that confirms an instant transfer: amount, fee, payee and arrival time.' },
  { title: 'Recent transactions list', epic: 'home', status: 'in_progress', assignees: ['sofia', 'daniel'], started: 10 },
  { title: 'Welcome screen illustrations', epic: 'onboarding', status: 'in_progress', assignees: ['priya'], started: 5 },
  { title: 'Idempotent transfer requests', epic: 'payments', status: 'in_progress', assignees: ['kenji'], started: 12 },
  { title: measured, epic: 'payments', status: 'in_review', assignees: ['kenji'], deadline: 1, started: 9,
    checklist: { done: 3, steps: ['Index payee names', 'Match names despite typos', 'Rank recent payees first'] } },
  { title: 'Biometric sign-in on Android', track: 'mobile', status: 'in_review', assignees: ['sofia'], started: 13 },
  { title: 'Dark mode for the accounts home', epic: 'home', status: 'in_review', assignees: ['priya', 'daniel'], started: 4 },
  { title: 'Accessibility review of the accounts home', epic: 'home', status: 'planning', assignees: ['priya'], deadline: 9,
    checklist: { done: 0, steps: ['Contrast of the balance cards', 'Screen reader order', 'Larger text sizes'] } },
  { title: 'Card freeze and unfreeze', epic: 'cards', status: 'planning', assignees: ['daniel'] },
  { title: 'Per-category spending limits', epic: 'cards', status: 'planning', assignees: [] },
  { title: 'Notification preferences screen', epic: 'push', status: 'planning', assignees: ['sofia'] },
  { title: 'Device token registration service', epic: 'push', status: 'planning', assignees: ['kenji'] },
];

const ideas = ['Round-up savings on card payments', 'Split a bill with contacts'];

// The results of the measured task: an HTML file whose script draws the chart and works its filter.
const report = { name: 'payee-search-results.html', mimeType: 'text/html', content: `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Right payee on top</title>
<style>
  body { width:720px; margin:32px auto; color:#1a2a40; font:15px/1.4 system-ui, sans-serif; }
  header { display:flex; align-items:center; justify-content:space-between; }
  h1 { margin:0; font-size:24px; }
  fieldset { display:flex; margin:0; padding:3px; border:0; border-radius:10px; background:#e9edf2; }
  button { padding:6px 14px; border:0; border-radius:8px; background:none; color:inherit; font:inherit; cursor:pointer; }
  [aria-pressed=true] { background:#fff; box-shadow:0 1px 3px #1a2a4033; font-weight:600; }
  .key { display:flex; gap:20px; margin:20px 0 12px; color:#56657a; }
  .key span::before { content:''; display:inline-block; width:11px; height:11px; margin-right:7px; border-radius:3px; background:#c3ccd8; }
  .key span + span::before { background:#1f6fa8; }
  .chart, .typos { display:grid; grid-template-columns:repeat(3, 1fr); text-align:center; }
  .chart { height:300px; margin-bottom:8px; border-bottom:1px solid #c3ccd8; background:repeating-linear-gradient(#e9edf2 0 1px, transparent 1px 25%); }
  .chart div { display:flex; gap:10px; align-items:end; justify-content:center; }
  .chart b { box-sizing:border-box; width:64px; height:calc(var(--share) * 1%); padding-top:6px; border-radius:6px 6px 0 0; background:#c3ccd8; }
  .chart b + b { background:#1f6fa8; color:#fff; }
</style>
<header><h1>Right payee on top</h1><fieldset aria-label="Names"></fieldset></header>
<div class="key"><span>Exact match</span><span>Fuzzy match</span></div>
<div class="chart"></div>
<div class="typos"><span>No typo</span><span>One typo</span><span>Two typos</span></div>
<script>
  // How many searches put the right payee on top, with an exact and with a fuzzy match, by the number of typos.
  const shares = {
    'All names': [[88, 99], [34, 96], [12, 81]],
    'Short names': [[84, 98], [21, 89], [6, 58]],
    'With accents': [[61, 99], [24, 95], [9, 79]],
  };
  const filter = document.querySelector('fieldset'), chart = document.querySelector('.chart');
  function show(names) {
    chart.innerHTML = shares[names].map(pair => '<div>' + pair.map(share => '<b style="--share:' + share + '">' + share + '%</b>').join('') + '</div>').join('');
    for (const button of filter.children) button.ariaPressed = button.textContent === names;
  }
  for (const names of Object.keys(shares)) {
    const button = filter.appendChild(document.createElement('button'));
    button.textContent = names;
    button.onclick = () => show(names);
  }
  show('All names');
</script>
` };

const blockReason = 'Waiting for the final fee wording from compliance. @Maya Lindqvist is following up with them this week.';

// How long before now each seeding phase appears to have happened, in seconds.
const MINUTE = 60, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const phases = {
  setup: 14 * DAY,
  finished: 6 * DAY,
  backlog: 5 * DAY,
  started: 3 * DAY + 4 * HOUR,
  blocked: 2 * DAY + HOUR,
};

// The work on the featured task, after the phases above: a logged event, a move
// of its card, the mockup or a comment, whose `replyTo` is the text it answers.
// `@Full Name` becomes a mention.
const work = [
  { ago: 9 * HOUR + 30 * MINUTE, author: 'daniel', event: 'Plan started' },
  { ago: 8 * HOUR + 50 * MINUTE, author: 'daniel', event: 'Plan ready', note: 'Three cards for the beta' },
  { ago: 8 * HOUR + 15 * MINUTE, author: 'maya', event: 'Plan approved' },
  { ago: 8 * HOUR + 10 * MINUTE, author: 'daniel', status: 'in_progress' },
  { ago: 7 * HOUR + 20 * MINUTE, author: 'priya', mockup: 'balance-cards-mockup.png' },
  { ago: 7 * HOUR, author: 'priya', text: 'Updated the mockup: the next card now peeks in by 24 px, so the row reads as swipeable. @Daniel Okafor can you check it on the smaller iPhones?' },
  { ago: 6 * HOUR + 30 * MINUTE, author: 'daniel', replyTo: 'Updated the mockup', text: 'Checked on the SE and the 13 mini. The peek works, but balances over 1,000,000 wrap onto two lines, so I’ll step the figure down one size for long amounts.' },
  { ago: 6 * HOUR + 10 * MINUTE, author: 'daniel', event: 'Commit pushed', note: 'Smaller figures for long amounts' },
  { ago: 5 * HOUR, author: 'daniel', event: 'Tests started' },
  { ago: 4 * HOUR + 40 * MINUTE, author: 'daniel', event: 'Tests failed', note: '2 of 48 snapshots' },
  { ago: 4 * HOUR + 35 * MINUTE, author: 'daniel', event: 'Fix started' },
  { ago: 3 * HOUR, author: 'maya', text: 'Looks good. Let’s keep it to three cards for the beta and send the rest to All accounts.' },
  { ago: 2 * HOUR + 35 * MINUTE, author: 'daniel', event: 'Commit pushed', note: 'Cards keep their height' },
  { ago: 45 * MINUTE, author: 'daniel', text: 'Long amounts fit now, and the build is on TestFlight. I’ll move this to review once the snapshot tests pass.' },
  { ago: 40 * MINUTE, author: 'daniel', event: 'Tests started' },
];

// ---------------------------------------------------------------------------
// The instance

const today = new Date();
function day(offset) {
  return new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + offset)).toISOString().slice(0, 10);
}

const serveData = () => serve(binary, dataDir, PORTS, { ONELOOP_TIMEZONE: 'UTC' });

// ---------------------------------------------------------------------------
// Seeding

async function signIn(url, username, password) {
  const api = await request.newContext({ baseURL: url, extraHTTPHeaders: { Origin: url } });
  const login = await api.post('/api/auth/login', { data: { username, password } });
  if (!login.ok()) throw new Error(`sign in ${username}: ${await login.text()}`);
  return { api, user: (await login.json()).user };
}

/** Send a command and return the item it created or changed. */
async function write(api, operation, payload, expectedRevision) {
  return (await command(api, operation, payload, expectedRevision)).entities[0];
}

function mentions(text, userIds) {
  const found = [];
  for (const [key, person] of Object.entries(people)) {
    const label = `@${person.name}`;
    const start = text.indexOf(label);
    if (start >= 0) found.push({ kind: 'user', userId: userIds[key], startOffset: start, endOffset: start + label.length, label });
  }
  return found;
}

/** A small phone mockup of the carousel, rendered in the browser, to attach to the featured task. */
async function renderMockup(browser) {
  const page = await browser.newPage({ viewport: { width: 360, height: 360 }, deviceScaleFactor: 2 });
  await page.setContent(`<!doctype html><style>
    body { margin:0; height:360px; display:grid; place-items:center; background:#e9edf2; font:600 13px/1.3 system-ui, sans-serif; }
    .phone { width:210px; height:330px; margin-top:60px; padding:22px 0 0 16px; border-radius:30px; background:#fff; box-shadow:0 10px 30px #1a2a4022; overflow:hidden; }
    .row { display:flex; gap:10px; }
    .card { flex:0 0 150px; height:92px; padding:12px; box-sizing:border-box; border-radius:14px; color:#fff; }
    .card small { display:block; font-weight:500; opacity:.8; }
    .card b { display:block; margin-top:22px; font-size:17px; }
    .everyday { background:linear-gradient(135deg,#1f4e79,#2f7fb8); }
    .savings { background:linear-gradient(135deg,#1c6b5a,#39a58a); }
    .line { height:9px; margin:14px 16px 0 0; border-radius:5px; background:#e4e8ee; }
    .short { width:55%; }
  </style><div class="phone"><div class="row">
    <div class="card everyday"><small>Everyday</small><b>€2,418.50</b></div>
    <div class="card savings"><small>Savings</small><b>€12,960</b></div>
  </div><div class="line"></div><div class="line short"></div><div class="line"></div><div class="line short"></div></div>`);
  const png = await page.screenshot();
  await page.close();
  return png;
}

/**
 * Start the phase of `ago` seconds before now on a whole second, so every
 * timestamp the server writes belongs to exactly one phase.
 */
async function phase(log, ago) {
  const start = Math.floor(Date.now() / 1000) + 1;
  await new Promise(done => setTimeout(done, start * 1000 - Date.now() + 5));
  log.push({ ago, start });
}

async function seed(browser, log) {
  await phase(log, phases.setup);
  const passwords = {};
  for (const [username, person] of Object.entries(people)) {
    passwords[username] = randomUUID();
    cli(binary, dataDir, ['user', 'add', username, '--name', person.name, '--password-stdin', ...(person.admin ? ['--admin'] : [])], `${passwords[username]}\n`);
  }
  const server = await serveData();
  const clients = {};
  try {
    const userIds = {};
    for (const username of Object.keys(people)) {
      const { api, user } = await signIn(server.url, username, passwords[username]);
      clients[username] = api;
      userIds[username] = user.id;
      if (people[username].admin) continue;
      // Everyone but the first admin chooses a new password at first sign-in.
      const changed = await api.post('/api/auth/change-password', { data: { currentPassword: passwords[username], newPassword: randomUUID() } });
      if (!changed.ok()) throw new Error(`change password ${username}: ${await changed.text()}`);
    }
    const lead = clients.maya;
    const project = await write(lead, 'project.create', { name: 'Harbor', taskPrefix: 'HBR' });
    for (const [username, userId] of Object.entries(userIds)) {
      await write(lead, 'membership.add', { projectId: project.id, userId, manageRoadmap: username === 'maya', manageBoard: true });
    }
    const trackIds = {}, epicIds = {}, created = {};
    for (const track of tracks) {
      trackIds[track.key] = (await write(lead, 'track.create', { projectId: project.id, name: track.name })).id;
    }
    for (const epic of epics) {
      epicIds[epic.key] = (await write(lead, 'epic.create', {
        projectId: project.id, trackId: trackIds[epic.track], title: epic.title,
        description: epic.description, startDate: day(epic.start), endDate: day(epic.end),
      })).id;
    }
    for (const milestone of milestones) {
      await write(lead, 'milestone.create', { projectId: project.id, title: milestone.title, description: milestone.description, milestoneDate: day(milestone.day) });
    }
    const create = async task => {
      const track = task.track ?? epics.find(epic => epic.key === task.epic).track;
      created[task.title] = await write(lead, 'task.create', {
        projectId: project.id, trackId: trackIds[track], ...(task.epic ? { epicId: epicIds[task.epic] } : {}),
        title: task.title, description: task.description ?? '',
        deadline: task.deadline === undefined ? null : day(task.deadline), assigneeIds: task.assignees.map(key => userIds[key]),
      });
    };
    for (const task of tasks.filter(item => item.status !== 'planning')) await create(task);
    // Each task's first assignee moves it, as they would on the Board.
    const move = async (task, status) => {
      const { id, revision } = created[task.title];
      created[task.title] = await write(clients[task.assignees[0] ?? 'maya'], 'task.move', { taskId: id, status }, revision);
    };
    // A new or moved task goes to the top of its column, so fill each column
    // from the bottom up.
    const bottomUp = (...statuses) => tasks.filter(item => statuses.includes(item.status)).reverse();

    await phase(log, phases.finished);
    for (const task of bottomUp('done')) await move(task, 'done');
    const roadmap = await (await lead.get(`/api/projects/${project.id}/roadmap`)).json();
    for (const epic of epics.filter(item => item.done)) {
      await write(lead, 'epic.complete', { id: epicIds[epic.key] }, findById(roadmap, epicIds[epic.key]).revision);
    }

    await phase(log, phases.backlog);
    for (const task of bottomUp('planning')) await create(task);
    for (const title of ideas) await write(lead, 'pool.create', { projectId: project.id, scope: 'team', title });

    await phase(log, phases.started);
    for (const task of bottomUp('in_progress', 'in_review').filter(item => item.title !== featured)) await move(task, 'in_progress');
    for (const task of bottomUp('in_review')) await move(task, 'in_review');
    await attachFile(clients.kenji, created[measured].id, report);
    // Each task's first assignee writes its checklist and ticks the steps done.
    for (const task of tasks.filter(item => item.checklist)) {
      const author = clients[task.assignees[0] ?? 'maya'];
      for (const [index, title] of task.checklist.steps.entries()) {
        const item = await write(author, 'task.checklist.add', { taskId: created[task.title].id, title });
        if (index < task.checklist.done) await write(author, 'task.checklist.update', { itemId: item.id, done: true }, item.revision);
      }
    }

    await phase(log, phases.blocked);
    await write(clients.sofia, 'task.block', { taskId: created[blocked].id, reason: blockReason, mentions: mentions(blockReason, userIds) }, created[blocked].revision);

    const { id: taskId, taskKey } = created[featured], mockup = await renderMockup(browser), comments = [];
    for (const { ago, author, event, note, status, mockup: name, text, replyTo } of work) {
      await phase(log, ago);
      const api = clients[author];
      if (event) await write(api, 'task.event.log', { taskId, event, note });
      else if (status) await write(api, 'task.move', { taskId, status }, created[featured].revision);
      else if (name) {
        await attachFile(api, taskId, { name, mimeType: 'image/png', content: mockup });
      } else {
        const replyToId = replyTo && comments.find(comment => comment.content.startsWith(replyTo)).id;
        comments.push(await write(api, 'discussion.comment.create', { taskId, content: text, mentions: mentions(text, userIds), replyToId }));
      }
    }
    await phase(log, 0);
    return { password: passwords.maya, taskKey, reportKey: created[measured].taskKey };
  } finally {
    await Promise.all(Object.values(clients).map(api => api.dispose()));
    await stopServer(server);
  }
}

function findById(value, id) {
  if (!value || typeof value !== 'object') return null;
  if (value.id === id) return value;
  for (const item of Object.values(value)) {
    const found = findById(item, id);
    if (found) return found;
  }
  return null;
}

/**
 * Move every timestamp written during a phase to that phase's place in the
 * story. Order is preserved; expiry times are left alone. Run only while the
 * server is stopped.
 */
async function backdate(log) {
  // node:sqlite is still experimental in Node 22; keep its warning out of the output.
  const emitWarning = process.emitWarning;
  process.emitWarning = (warning, ...rest) => { if (!String(warning).includes('SQLite')) emitWarning.call(process, warning, ...rest); };
  const { DatabaseSync } = await import('node:sqlite');
  process.emitWarning = emitWarning;

  const now = log.at(-1).start;
  const shifts = log.slice(0, -1).map((entry, i) => ({ from: entry.start, to: log[i + 1].start, by: entry.start - (now - entry.ago) }));
  const shifted = column => `CASE ${shifts.map(({ from, to, by }) => `WHEN ${column} >= ${from} AND ${column} < ${to} THEN ${column} - ${by}`).join(' ')} ELSE ${column} END`;
  const db = new DatabaseSync(join(dataDir, 'oneloop.sqlite3'));
  // The triggers that index texts name these functions of the server. No text changes here, so they never call them.
  for (const name of ['oneloop_fold', 'oneloop_words']) db.function(name, text => text);
  try {
    db.exec('BEGIN');
    for (const { name: table } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
      const assignments = db.prepare(`PRAGMA table_info("${table}")`).all()
        .filter(column => column.type === 'INTEGER' && column.name.endsWith('_at') && !column.name.includes('expires'))
        .map(column => `"${column.name}" = ${shifted(`"${column.name}"`)}`);
      if (assignments.length) db.exec(`UPDATE "${table}" SET ${assignments.join(', ')}`);
    }
    // Work started and ended on different days, as a team's does, so the Roadmap's bars have their lengths.
    const work = db.prepare('UPDATE tasks SET started_at = COALESCE(?, started_at), completed_at = COALESCE(?, completed_at) WHERE title = ?');
    for (const task of tasks.filter(item => item.started || item.finished)) {
      work.run(task.started ? now - task.started * DAY - 3 * HOUR : null, task.finished ? now - task.finished * DAY - 5 * HOUR : null, task.title);
    }
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// Capture

async function settle(page) {
  await page.evaluate(async () => {
    document.activeElement?.blur();
    await document.fonts.ready;
    await Promise.all([...document.images].map(image => image.decode().catch(() => {})));
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  // Give late background reads, such as counters, a moment to render.
  await page.waitForTimeout(500);
}

async function capture(browser, url, { password, taskKey, reportKey }) {
  const context = await browser.newContext({
    viewport: VIEWPORT, deviceScaleFactor: 2, colorScheme: 'light', reducedMotion: 'reduce',
    locale: 'en-US', timezoneId: 'UTC',
  });
  await context.addInitScript(() => localStorage.setItem('oneloop.theme', 'light'));
  const page = await context.newPage();
  const login = await page.request.post(`${url}/api/auth/login`, { data: { username: 'maya', password }, headers: { Origin: url } });
  if (!login.ok()) throw new Error(`sign in: ${await login.text()}`);

  const shots = {
    board: { route: 'board', ready: '.col .card' },
    search: {
      route: 'board', ready: '.col .card', size: { width: 960, height: 600 },
      arrange: async () => {
        await page.keyboard.press('Control+K');
        await page.locator('.search-field input').fill('card');
        await page.locator('a.search-hit').first().waitFor();
      },
    },
    // The Roadmap opens at the scale that fits the work, with that work in view.
    roadmap: { route: 'roadmap', ready: '.rt-body .rt-bar' },
    task: {
      route: `task/${taskKey}`, ready: '.tl-cmt',
      // The activity sits below the fold: scroll until the upload area has
      // just left the view, so the attachment leads into it.
      arrange: () => page.evaluate(() => {
        const scroller = document.querySelector('.task-page');
        const upload = document.querySelector('.attachment-dropzone');
        scroller.scrollTop += upload.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top + 1;
      }),
    },
    file: {
      route: `task/${reportKey}?file=${report.name}`, ready: 'iframe.html-preview', size: { width: 1200, height: 580 },
      arrange: () => page.frameLocator('iframe.html-preview').locator('.chart b').first().waitFor(),
    },
  };
  const files = [];
  for (const [name, shot] of Object.entries(shots)) {
    await page.setViewportSize(shot.size ?? VIEWPORT);
    await page.goto(`${url}/#/${shot.route}`);
    await page.locator('.sidebar').waitFor();
    await page.locator(shot.ready).first().waitFor();
    await shot.arrange?.();
    await settle(page);
    const file = join(output, `${name}.png`);
    await page.screenshot({ path: file, animations: 'disabled', caret: 'hide' });
    files.push(file);
  }
  await context.close();
  return files;
}

/** Compress with pngquant and oxipng when they are installed; otherwise keep the originals. */
function optimize(file) {
  const installed = tool => spawnSync(tool, ['--version'], { stdio: 'ignore' }).status === 0;
  if (installed('pngquant')) spawnSync('pngquant', ['--force', '--skip-if-larger', '--strip', '--quality=85-100', '--output', file, file]);
  if (installed('oxipng')) spawnSync('oxipng', ['--opt', '4', '--strip', 'safe', file]);
}

// ---------------------------------------------------------------------------

if (!existsSync(binary)) throw new Error(`Missing ${binary}. Build it with \`cargo test --locked --all-targets --no-run\`, or set ONELOOP_TEST_BINARY.`);
await rm(dataDir, { recursive: true, force: true });
await mkdir(dataDir, { recursive: true });
await mkdir(output, { recursive: true });
cli(binary, dataDir, ['db', 'migrate']);

const browser = await chromium.launch();
try {
  const log = [];
  const story = await seed(browser, log);
  await backdate(log);
  const server = await serveData();
  try {
    for (const file of await capture(browser, server.url, story)) {
      optimize(file);
      console.log(`${relative(repository, file)}  ${Math.round((await stat(file)).size / 1024)} KB`);
    }
  } finally {
    await stopServer(server);
  }
} finally {
  await browser.close();
}
