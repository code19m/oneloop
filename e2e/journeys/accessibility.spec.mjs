// Accessibility: automated scans, keyboard focus, announcements and layouts.
import { test, expect, attachFile, fulfillChanged, openApp, command, useTheme, holdResponses, scan } from '../support/test.mjs';

for (const theme of ['light', 'dark']) {
  test(`views and open controls have no serious accessibility violations (${theme})`, { tag: theme === 'light' ? '@smoke' : [] }, async ({ page, instance }) => {
    test.setTimeout(90_000);
    page.setDefaultTimeout(10_000);
    // The Board and the task page are scanned with a blocked task. Its page also has times in
    // stages, and a chat: someone else's comment and the owner's reply to it.
    const { project, track, task: chatTask } = instance.projects[0];
    for (const event of ['Plan started', 'Build started']) await command(instance.api, 'task.event.log', { taskId: chatTask.id, event, note: 'From the brief' });
    // As if each event had taken a while: a stage shows its time from a minute on.
    await page.route('**/api/tasks/*/activity', route => fulfillChanged(route, async response => {
      const { visits } = await response.json();
      for (const { entries } of visits) for (const entry of entries) if (entry.event) entry.minutes = { work: 90, waiting: 0, noActivity: 0 };
      return { response, json: { visits } };
    }));
    await command(instance.api, 'task.block', { taskId: chatTask.id, reason: 'Waiting for the API', mentions: [] }, chatTask.revision);
    // The question mentions the owner, whose Inbox lists it.
    const [question] = (await command(instance.writer, 'discussion.comment.create', { taskId: chatTask.id, content: '@Smoke Owner Which API do we call?', mentions: [{ kind: 'user', userId: instance.identity.user.id, startOffset: 0, endOffset: 12, label: '@Smoke Owner' }] })).entities;
    await command(instance.api, 'discussion.comment.create', { taskId: chatTask.id, content: 'The new one.', replyToId: question.id, mentions: [] });
    // The Roadmap has more work in progress than it shows as bars, some of it late, and milestones
    // alone and too close for a card each.
    const day = offset => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    for (const [index, offset] of [-2, 5, 9, 13, 17].entries()) {
      const [made] = (await command(instance.api, 'task.create', { projectId: project.id, trackId: track.id, title: `Roadmap work ${index + 1}`, deadline: day(offset) })).entities;
      await command(instance.api, 'task.move', { taskId: made.id, status: 'in_progress' }, made.revision);
    }
    for (const [title, offset] of [['Beta', 3], ['Launch', 40], ['Launch party', 41]]) await command(instance.api, 'milestone.create', { projectId: project.id, title, milestoneDate: day(offset) });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await useTheme(page, theme);
    await page.goto(instance.url);
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    await scan(page, 'login');
    await openApp(page, instance, 'board');
    await page.evaluate(value => Theme.set(value), theme);
    await expect(page.locator('.card .blocked-badge')).toBeVisible();
    await scan(page, 'Board');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByRole('dialog', { name: 'Search' });
    await search.getByRole('combobox').fill('seeded api');
    await expect(search.getByRole('option')).toHaveCount(1);
    await scan(page, 'Search');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Task', exact: true }).click();
    const task = page.getByRole('dialog', { name: 'New task' });
    await expect(task).toBeVisible();
    await scan(page, 'New task');
    await task.getByRole('button', { name: 'Open deadline calendar' }).click();
    await expect(page.getByRole('dialog', { name: 'Deadline calendar' })).toBeVisible();
    await scan(page, 'Date picker');
    await page.keyboard.press('Escape');
    await task.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: /^Pool(?: |$)/ }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await scan(page, 'Pool');
    await page.keyboard.press('Escape');
    for (const route of ['roadmap', `task/${chatTask.taskKey}`, 'knowledge', 'inbox', 'settings']) {
      await page.evaluate(value => { location.hash = `#/${value}`; }, route);
      await expect.poll(() => page.evaluate(() => App.context().view)).toBe(route.startsWith('task/') ? 'task' : route);
      if (route.startsWith('task/')) {
        await expect(page.locator('.task-block')).toBeVisible();
        await expect(page.locator('.stage-lane')).toHaveText([/Plan\s*1h 30m/, /Build\s*1h 30m/]);
      }
      if (route === 'roadmap') for (const mark of ['.rt-stat-late', '.rt-more', '[data-milestone]', '[data-milestones]']) await expect(page.locator(mark)).not.toHaveCount(0);
      if (route === 'inbox') await expect(page.getByRole('button', { name: 'Mark read', exact: true })).toBeVisible();
      await scan(page, route);
      if (!route.startsWith('task/')) continue;
      await page.getByRole('button', { name: 'Log event' }).click();
      await expect(page.getByRole('option', { name: /Build started/ })).toBeVisible();
      await scan(page, 'Log event');
      await page.getByRole('button', { name: /^Time:/ }).click();
      await scan(page, 'Time of an event');
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    }
  });
}

test('disclosure controls expose names, expansion and keyboard focus', async ({ page, instance }) => {
  await openApp(page, instance, 'board');
  await expect(page.locator('.switcher-btn')).toHaveAccessibleName('Project: Browser primary');
  const filter = page.locator('[data-filter-key]').first();
  await expect(filter).toHaveAttribute('aria-expanded', 'false');
  await filter.click();
  await expect(filter).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator(`[id="${await filter.getAttribute('aria-controls')}"]`)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(filter).toBeFocused();
  await expect(filter).toHaveAttribute('aria-expanded', 'false');
  const profile = page.locator('.me-chip');
  await profile.focus();
  await page.keyboard.press('Enter');
  await expect(profile).not.toHaveAttribute('aria-haspopup');
  await expect(profile).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#action-menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(profile).toBeFocused();
  await page.locator('.card').first().click();
  await expect(page.getByRole('button', { name: 'Back to Board', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Upload a file', exact: true })).toBeVisible();
  const title = page.locator('.tp-title');
  await title.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(title).toBeFocused();
  expect(await title.evaluate(el => getComputedStyle(el).outlineWidth)).toBe('2px');
});

test('a sensitive action asks for the password in a named dialog once the sign-in is old', async ({ page, instance }) => {
  const created = await instance.api.post('/api/users', { data: { username: 'prompt_member', displayName: 'Prompt Member', isAdmin: false } });
  expect(created.ok()).toBeTruthy();
  // The client measures the sign-in age with the server's Date header, so a
  // server clock 31 minutes ahead makes this fresh sign-in too old to trust.
  await page.route('**/api/**', async route => {
    if (new URL(route.request().url()).pathname === '/api/events') { await route.continue(); return; }
    await fulfillChanged(route, response => ({ response, headers: { ...response.headers(), date: new Date(Date.now() + 31 * 60_000).toUTCString() } }));
  });
  await openApp(page, instance, 'users');
  await page.locator('.user-row').filter({ hasText: 'Prompt Member' }).click();
  await page.locator('.modal').getByRole('button', { name: 'Reset password', exact: true }).click();
  await page.locator('[data-confirm-accept]').click();
  const prompt = page.getByRole('dialog', { name: 'Confirm your identity', exact: true });
  await expect(prompt).toBeVisible();
  await prompt.getByRole('button', { name: 'Cancel' }).click();
  await expect(prompt).toHaveCount(0);
  await page.unrouteAll({ behavior: 'wait' });
});

test('dialogs, drawer, menu and searchable selector keep keyboard focus', async ({ page, instance }) => {
  const { project, track } = instance.projects[0];
  for (let i = 0; i < 8; i++) await command(instance.api, 'epic.create', { projectId: project.id, trackId: track.id, title: `Keyboard choice ${i}`, startDate: '2026-09-24' });
  await openApp(page, instance, 'board');
  const newTask = page.getByRole('button', { name: 'Task', exact: true });
  await newTask.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'New task' });
  await expect(dialog).toBeVisible();
  const title = dialog.getByRole('textbox', { name: 'Title', exact: true });
  const description = dialog.getByRole('textbox', { name: /Description/ });
  await expect(title).toBeFocused();
  await expect(description).toBeVisible();
  expect(await dialog.locator('label').filter({ hasText: 'Title' }).first().getAttribute('for')).toBe(await title.getAttribute('id'));
  expect(await dialog.locator('label').filter({ hasText: 'Description' }).first().getAttribute('for')).toBe(await description.getAttribute('id'));
  expect(await dialog.evaluate(() => ({
    shell: document.querySelector('.main').inert,
    sidebar: document.querySelector('.sidebar').inert,
    duplicates: [...document.querySelectorAll('[id]')].map(el => el.id).filter((id, index, all) => all.indexOf(id) !== index),
  }))).toEqual({ shell: true, sidebar: true, duplicates: [] });
  await title.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Create task' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(title).toBeFocused();
  await dialog.getByRole('button', { name: /^Epic / }).click();
  const search = page.locator('.pop-search');
  await expect(search).toBeFocused();
  await search.press('Escape');
  const epicTrigger = dialog.getByRole('button', { name: /^Epic / });
  await expect(epicTrigger).toBeFocused();
  await epicTrigger.click();
  await search.fill('Keyboard choice 3');
  await search.press('ArrowDown');
  await search.press('Enter');
  await expect(epicTrigger).toBeFocused();
  await expect(dialog.locator('input[name="epicId"]')).not.toHaveValue('');
  await epicTrigger.click();
  await search.press('Tab');
  await expect(page.locator('.pop')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Assignees' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(newTask).toBeFocused();

  const roadmapRead = page.waitForResponse(response => response.url().includes(`/api/projects/${project.id}/roadmap`));
  const countRead = page.waitForResponse(response => response.url().includes(`/api/projects/${project.id}/counts`));
  await page.getByRole('button', { name: 'Roadmap', exact: true }).click();
  await Promise.all([roadmapRead, countRead]);
  const epic = page.locator('.rt-epic-label[data-epic]').first();
  await expect(epic).toBeVisible();
  await epic.press('Enter');
  const drawer = page.locator('.peek');
  await expect(drawer).toHaveAttribute('role', 'dialog');
  await expect(drawer.getByRole('button', { name: 'Close epic' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(drawer.locator('button').last()).toBeFocused();
  const edit = drawer.getByRole('button', { name: 'Edit epic' });
  await edit.click();
  const epicDialog = page.getByRole('dialog', { name: 'Edit epic' });
  await expect(epicDialog.getByRole('textbox', { name: 'Title' })).toBeFocused();
  expect(await drawer.evaluate(el => el.inert)).toBe(true);
  await page.keyboard.press('Shift+Tab');
  await expect(epicDialog.getByRole('button', { name: 'Save', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(epicDialog).toHaveCount(0);
  await expect(edit).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(epic).toBeFocused();

  const account = page.locator('.me-chip');
  await account.focus();
  await account.press('Enter');
  await expect(page.locator('.menu button').first()).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('.menu')).toHaveCount(0);
});

test('landmarks, Board context, field descriptions and move focus survive navigation', async ({ page, instance }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { task } = instance.projects[0];
  await openApp(page, instance, 'board');
  // Change the deadline once the page is live, so its refresh finishes before keyboard checks.
  await command(instance.api, 'task.update', { taskId: task.id, deadline: '2020-01-01' }, task.revision);
  await expect(page.locator('.dl.late')).toContainText('Overdue');
  await expect(page.getByRole('main')).toHaveCount(1);
  await page.locator('.skip-link').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  for (const name of ['Planning', 'In Progress', 'In Review', 'Done']) await expect(page.getByRole('region', { name, exact: true }).getByRole('heading', { name, exact: true })).toBeVisible();
  const title = page.locator('.card-title-button').first();
  await expect(title).toHaveAccessibleDescription(new RegExp(`${task.taskKey}.*Planning.*Due 2020-01-01.*Overdue`));
  await title.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.topbar h1')).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Properties', level: 2 })).toBeVisible();
  await page.evaluate(() => App.nav('board'));
  await expect(page.getByRole('heading', { name: 'Board', exact: true })).toBeFocused();
  const move = page.getByRole('button', { name: `Move ${task.taskKey}`, exact: true });
  await move.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Move to In Progress', exact: true }).click();
  await expect(move).toBeFocused();
  await expect(page.locator('[data-announce="polite"]')).toContainText(`${task.taskKey} moved to In Progress`);
  await expect.poll(() => page.evaluate(() => App.context().movePending)).toBe(false);
  await expect(page.locator('[data-col="progress"] .card')).toHaveCount(1);
  await page.getByRole('button', { name: 'Task', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New task' }), field = dialog.getByRole('textbox', { name: 'Title', exact: true });
  await field.evaluate(el => { const hint = document.createElement('span'); hint.id = 'existing-help'; hint.textContent = 'Existing help'; el.parentNode.append(hint); el.setAttribute('aria-describedby', hint.id); });
  await dialog.getByRole('button', { name: 'Create task' }).click();
  await expect(field).toHaveAccessibleDescription('Existing help This field is required.');
  await field.fill('A title');
  await expect(field).toHaveAccessibleDescription('Existing help');
  await expect(field).not.toHaveAttribute('aria-invalid');
  // The dialog holds typed text, so Escape asks first.
  await page.keyboard.press('Escape');
  await page.getByRole('alertdialog', { name: 'Discard changes?' }).getByRole('button', { name: 'Discard' }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: /^Pool(?: |$)/ }).click();
  await expect(page.getByRole('dialog', { name: 'Pool', exact: true })).toBeVisible();
});

test('Blocked reasons and comment times add no Tab stops, and keep their details for every reader', async ({ page, instance, browserName, allowedConsoleErrors }) => {
  // WebKit reports Playwright's own injected stylesheet as a CSP refusal.
  if (browserName === 'webkit') allowedConsoleErrors.push(/Refused to apply a stylesheet because its hash, its nonce, or 'unsafe-inline'/);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { task } = instance.projects[0];
  await command(instance.api, 'task.block', { taskId: task.id, reason: 'Waiting for the API', mentions: [] }, task.revision);
  await command(instance.api, 'discussion.comment.create', { taskId: task.id, content: 'A comment with a time', mentions: [] });
  await openApp(page, instance, 'board');
  const title = page.locator('.card-title-button'), tooltip = page.getByRole('tooltip');
  await expect(title).toHaveAccessibleDescription(/Blocked: Waiting for the API — Smoke Owner · /);
  await page.locator('.card .card-move').focus();
  await page.keyboard.press('Shift+Tab');
  expect(await page.evaluate(() => !!document.activeElement?.closest('.card')), 'the badge is no Tab stop').toBe(false);
  await page.locator('.card .blocked-badge').hover();
  await expect(tooltip).toHaveText(/^Waiting for the API — Smoke Owner · /);
  for (const theme of ['light', 'dark']) {
    // Reduce motion still gives each color change 0.01ms, and WebKit can start
    // those transitions a few frames late, so scan once every one has finished.
    await page.evaluate(async value => {
      Theme.set(value);
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      await frame(); await frame();
      await Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {})));
      await frame();
    }, theme);
    // WebKit on Linux can repaint the page heading a little later still: wait
    // until it has the color a heading drawn now in this theme gets.
    await expect.poll(() => page.evaluate(() => {
      const heading = document.querySelector('h1'), probe = document.createElement('h1');
      probe.className = heading.className;
      heading.parentElement.append(probe);
      const settled = getComputedStyle(heading).color === getComputedStyle(probe).color;
      probe.remove();
      return settled;
    }), { timeout: 5_000 }).toBe(true);
    await scan(page, `Blocked tooltip (${theme})`);
  }
  await page.keyboard.press('Escape');
  await expect(tooltip).toHaveCount(0);
  // Keyboard users without a screen reader see the reason on the title instead.
  await page.locator('.card .card-move').focus();
  await page.keyboard.press('Tab');
  await expect(title).toBeFocused();
  await expect(tooltip).toHaveText(/^Waiting for the API — Smoke Owner · /);
  await expect(title).toHaveAccessibleDescription(/^[^]*Blocked: Waiting for the API[^]*$/);
  expect((await title.getAttribute('aria-describedby')).split(' ')).not.toContain('app-tip');
  await title.press('Enter');
  const comment = page.locator('[data-comment]');
  await expect(comment.getByRole('group')).toHaveAccessibleName(/^Smoke Owner \d{2}:\d{2}$/);
  await expect(page.locator('.activity-feed').getByRole('heading').last()).toHaveText(/^(Today|Yesterday)$/);
  await comment.locator('.comment-menu-button').focus();
  await page.keyboard.press('Shift+Tab');
  // The time between Reply and the menu is no Tab stop.
  await expect(comment.locator('.reply-action')).toBeFocused();
});

test('a focused file name keeps its tip while the task page scrolls, and the tip does not repeat the name', async ({ page, instance }) => {
  // The attachments load after the page and grow into place. Without motion,
  // the file name holds still until the test scrolls, so the first gap is final.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1280, height: 560 });
  const name = `quarterly-report-${'forecast-'.repeat(12)}.txt`;
  await attachFile(instance.api, instance.projects[0].task.id, { name, mimeType: 'text/plain', content: 'Hello world!' });
  await openApp(page, instance);
  const title = page.locator('.attachment-title'), tooltip = page.getByRole('tooltip');
  // Keyboard focus: WebKit's Tab skips links, so a key press comes first.
  await page.locator('.attachment-grip').focus();
  await page.keyboard.press('Shift');
  await title.focus();
  await expect(tooltip).toHaveText(name);
  await expect(title).toHaveAccessibleName(name);
  await expect(title).toHaveAccessibleDescription('');
  const gap = async () => (await tooltip.boundingBox()).y - (await title.boundingBox()).y;
  const [before, top] = [await gap(), (await title.boundingBox()).y];
  await page.locator('.task-doc').evaluate(element => element.scrollBy({ top: 40, behavior: 'instant' }));
  await expect.poll(async () => (await title.boundingBox()).y, { message: 'the page scrolled' }).toBeLessThan(top - 20);
  await expect.poll(async () => Math.abs(await gap() - before), { message: 'the tip moves with its link' }).toBeLessThanOrEqual(1);
});

test('a slow task load and a live update keep focus on the task heading', async ({ page, instance }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { task } = instance.projects[0];
  await openApp(page, instance, 'board');
  // A busy server: the task read outlasts the 120 ms before the loading skeleton shows.
  const read = await holdResponses(page, url => url.pathname === `/api/tasks/${task.taskKey}`);
  await page.locator('.card-title-button').first().focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.topbar h1')).toBeFocused();
  await read.started;
  await expect(page.locator('.loading-task')).toBeVisible();
  await command(instance.writer, 'task.update', { taskId: task.id, deadline: '2030-01-02' }, task.revision);
  await read.release();
  await expect(page.locator('#tpDl-input')).toHaveValue('2030-01-02');
  await expect(page.locator('.topbar h1')).toBeFocused();
});

test('page headings and the main area take focus without drawing a focus ring', async ({ page, instance }) => {
  const outline = locator => locator.evaluate(el => getComputedStyle(el).outlineStyle);
  await openApp(page, instance, 'roadmap');
  const heading = page.getByRole('heading', { name: 'Roadmap', exact: true });
  await expect(heading).toBeFocused();
  expect(await outline(heading)).toBe('none');
  await page.locator('.skip-link').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  expect(await outline(page.getByRole('main'))).toBe('none');
  // Controls keep their keyboard focus ring.
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle)).not.toBe('none');
});

test('the drawer contains focus through rerenders and returns it on close', async ({ page, instance }) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await openApp(page, instance, 'board');
  const toggle = page.getByRole('button', { name: 'Toggle sidebar' });
  await toggle.click();
  await expect.poll(() => page.evaluate(() => !!document.activeElement.closest('.sidebar'))).toBe(true);
  expect(await page.locator('main').evaluate(el => el.inert)).toBe(true);
  const roadmap = page.getByRole('button', { name: 'Roadmap', exact: true });
  await roadmap.focus();
  await page.evaluate(() => App.refresh());
  await expect(roadmap).toBeFocused();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press(i < 6 ? 'Tab' : 'Shift+Tab');
    expect(await page.evaluate(() => !!document.activeElement.closest('.sidebar,.menu-btn'))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  expect(await page.locator('main').evaluate(el => el.inert)).toBe(false);
  await toggle.click();
  await page.locator('.side-scrim').click({ position: { x: 700, y: 100 } });
  await expect(toggle).toBeFocused();
  await toggle.click();
  await page.getByRole('button', { name: 'Roadmap', exact: true }).click();
  await expect(page.locator('.topbar h1')).toBeFocused();
});

test('announcers persist across renders and stay exposed during confirmation', async ({ page, instance }) => {
  await openApp(page, instance, 'board');
  await page.evaluate(() => {
    window.originalAnnouncer = document.querySelector('[data-announce="polite"]');
    window.originalConnection = document.getElementById('connection-announcer');
    App.toast('First accessible update');
  });
  await expect(page.locator('[data-announce="polite"]')).toHaveText('First accessible update');
  await page.evaluate(() => { App.refresh(); App.confirm({ title: 'Confirm test', text: 'Keep the current task?', action: 'Keep', confirm() {} }); App.toast('Update during confirmation'); });
  await expect(page.locator('[data-announce="polite"]')).toHaveText('Update during confirmation');
  expect(await page.evaluate(() => document.querySelector('[data-announce="polite"]') === window.originalAnnouncer && !window.originalAnnouncer.closest('[inert]'))).toBe(true);
  await page.locator('[data-confirm-cancel]').click();
  await page.evaluate(() => Recovery.buildChanged());
  await expect(page.locator('#connection-announcer')).toContainText('oneloop was updated');
  await page.evaluate(() => App.refresh());
  expect(await page.evaluate(() => document.getElementById('connection-announcer') === window.originalConnection)).toBe(true);
});

test('forced colors keep selection and keyboard option outlines', async ({ page, instance, browserName }) => {
  test.skip(browserName === 'webkit', 'WebKit does not emulate forced colors');
  await page.emulateMedia({ forcedColors: 'active' });
  await openApp(page, instance);
  await page.locator('#select-tpState').click();
  await page.keyboard.press('ArrowDown');
  const option = page.locator('.pop-opt.focus');
  await expect(option).toHaveCount(1);
  expect(await option.evaluate(el => getComputedStyle(el).outlineStyle)).toBe('solid');
  expect(await page.locator('.nav-item.on').evaluate(el => getComputedStyle(el).forcedColorAdjust)).toBe('none');
});

const fileNames = [
  'contract-v1-review-notes-final.txt',
  'contract-v2-review-notes-final.txt',
  `quarterly-report-${'forecast-'.repeat(12)}.txt`,
  'contract-v3-source-archive.bin',
];

for (const theme of ['light', 'dark']) {
  test(`Inbox controls and long file names stay usable from phone to desktop widths (${theme})`, async ({ page, instance }) => {
    for (const name of fileNames) await attachFile(instance.api, instance.projects[0].task.id, { name, mimeType: name.endsWith('.bin') ? 'application/octet-stream' : 'text/plain', content: 'Hello world!' });
    await openApp(page, instance, 'inbox');
    await page.evaluate(value => window.App.setTheme(value), theme);
    const closeSidebarOnNarrowViews = async width => {
      if (width > 768) return;
      await page.evaluate(() => window.App.toggleSidebar(false));
      await expect.poll(() => page.locator('.sidebar').evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(1);
    };
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${instance.url}/#/inbox`);
      await expect(page.locator('.inbox-page')).toBeVisible();
      await closeSidebarOnNarrowViews(width);
      const projectFilter = page.locator('.inbox-filter-group .sel-btn');
      const unread = page.locator('.inbox-unread-filter');
      await expect(projectFilter).toBeVisible();
      await expect(unread).toBeVisible();
      for (const control of [projectFilter, unread]) {
        const rect = await control.boundingBox();
        expect(rect.x, `${width}: control left`).toBeGreaterThanOrEqual(2);
        expect(rect.x + rect.width, `${width}: control right`).toBeLessThanOrEqual(width - 2);
        await control.click();
        await expect(control).toBeFocused();
        if (control === projectFilter) await page.keyboard.press('Escape');
      }
      await page.goto(`${instance.url}/#/task/${instance.projects[0].task.taskKey}`);
      await expect(page.locator('.task-page')).toBeVisible();
      await closeSidebarOnNarrowViews(width);
      const cards = page.locator('.attachment-card');
      await expect(cards).toHaveCount(fileNames.length);
      for (let index = 0; index < fileNames.length; index += 1) {
        const card = cards.nth(index);
        await expect(card.locator('.attachment-title')).toHaveAttribute('data-tip', fileNames[index]);
        await expect(card.locator('.attachment-menu-button')).toBeVisible();
        const bounds = await card.evaluate(element => {
          const box = selector => { const rect = element.querySelector(selector).getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, width: rect.width }; };
          return { thumbnail: box('.attachment-thumbnail'), title: box('.attachment-title'), menu: box('.attachment-menu-button') };
        });
        expect(bounds.title.left, `${width}: the name is clear of the picture`).toBeGreaterThanOrEqual(bounds.thumbnail.right);
        expect(bounds.title.right).toBeLessThanOrEqual(bounds.menu.left);
        expect(bounds.menu.right).toBeLessThanOrEqual(width);
        expect(bounds.title.width, `${width}: ${fileNames[index]}`).toBeGreaterThan(110);
      }
    }
  });
}
