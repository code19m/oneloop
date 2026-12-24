// Search: the window over any page that finds tasks and epics of every project,
// and Knowledge of the project on screen.
import { expect, command, openApp } from '../support/test.mjs';
import { test, connected } from '../support/knowledge.mjs';

const parking = '# Parking\n\n## Where visitors of the north building leave their cars\n\nNot in front of the gate, where trucks turn.\n';
const deliveries = `# Deliveries\n\n${'A paragraph before the section.\n\n'.repeat(70)}## Loading dock\n\nRing the bell twice.\n\n${'A paragraph after it.\n\n'.repeat(20)}`;

test('Search finds work of every project and Knowledge of this one, and opens it at the words', { tag: '@smoke' }, async ({ page, context, instance, gitHost }) => {
  const [here, other] = instance.projects;
  await command(instance.api, 'task.update', { taskId: here.task.id, title: 'Repaint the loading dock' }, here.task.revision);
  await command(instance.api, 'task.create', { projectId: here.project.id, trackId: here.track.id, title: 'Ask the city to keep the whole street in front of the north gate free on Thursday mornings, for the trucks' });
  await command(instance.api, 'epic.create', { projectId: here.project.id, trackId: here.track.id, title: 'A second loading dock', startDate: '2026-09-24' });
  await command(instance.writer, 'discussion.comment.create', { taskId: other.task.id, content: 'The courier waits at the loading dock.', mentions: [] });
  await connected(instance, gitHost, { 'docs/README.md': '# Handbook\n', 'docs/deliveries.md': deliveries, 'docs/parking.md': parking });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openApp(page, instance, `roadmap/${here.project.id}`);

  const button = page.getByRole('button', { name: 'Search', exact: true }), shortcut = await button.getAttribute('aria-keyshortcuts');
  const search = page.getByRole('dialog', { name: 'Search' }), field = search.getByRole('combobox'), results = search.getByRole('option');
  await page.keyboard.press(shortcut);
  await expect(field).toBeFocused();
  // The beginnings of words, in any order.
  await field.fill('dock load');
  await expect(search.getByRole('group')).toHaveText([/^Tasks 2/, /^Epics 1/, /^Knowledge 1 Browser primary/]);
  await expect(results).toHaveText([/Repaint the loading dock/, /UIB seeded task.*Browser secondary.*Smoke Writer The courier waits at the loading dock/, /A second loading dock/, /deliveries\.md.*Loading dock Ring the bell twice/]);

  // The project's own work comes first, and Enter opens it.
  await page.keyboard.press('Enter');
  await expect(search).toHaveCount(0);
  await expect(page.locator('.tp-title')).toHaveValue('Repaint the loading dock');

  // From a task page, with the arrow keys: the last result, at its section.
  await button.click();
  await field.fill('loading dock');
  await expect(results).toHaveCount(4);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(page.locator('.knowledge-reader').getByRole('heading', { name: 'Loading dock' })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('heading', { name: 'Knowledge base' })).toBeFocused();

  // A phone shows the words that were found too, at the end of a long title or beside a long heading.
  await page.setViewportSize({ width: 360, height: 640 });
  await page.keyboard.press(shortcut);
  await field.fill('trucks');
  await expect(results).toHaveText([/Ask the city.*for the trucks/, /parking\.md.*Where visitors.*trucks turn/]);
  for (const mark of await results.locator('mark').all()) await expect(mark).toBeInViewport({ ratio: 1 });

  // Words found in a comment open its task there.
  await field.fill('courier');
  await results.filter({ hasText: 'courier' }).click();
  await expect(page.getByRole('article').filter({ hasText: 'The courier waits' })).toBeFocused();

  // Ctrl/⌘ and a click open a result in a new tab: an epic, on its Roadmap.
  await page.keyboard.press(shortcut);
  await field.fill('second dock');
  const [tab] = await Promise.all([context.waitForEvent('page'), results.click({ modifiers: ['ControlOrMeta'] })]);
  await expect(tab.getByRole('dialog', { name: 'A second loading dock' })).toBeVisible();
  await expect(search).toBeVisible();
});
