// HTML previews: a file's page runs its scripts, opens its links through the
// app, and has no other way to reach another site.
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test, expect, attachFile, openApp } from '../support/test.mjs';
import { listen, names, waysIn, waysPage } from '../support/ways-out.mjs';

/** Attach the page and open it in the file view. */
async function preview(page, name, html) {
  await page.locator('#attIn').setInputFiles({ name, mimeType: 'text/html', buffer: Buffer.from(html) });
  await page.locator('.attachment-title').filter({ hasText: name }).click();
  await expect(page.locator('iframe.html-preview')).toBeVisible();
}

const report = `<!doctype html><title>Weekly report</title>
<label>Filter <input name="filter"></label><ul><li>Slow export</li><li>Login fails</li></ul>
<a href="https://code.example/pull/214">PR #214</a>
<label>Order <input name="order"></label><button onclick="window.open('https://shop.example/orders/' + order.value)">Find order</button>
<button onclick="location.reload()">Start again</button>
<script>
const [filter, order] = document.querySelectorAll('input');
filter.oninput = () => {
  localStorage.filter = filter.value;
  for (const item of document.querySelectorAll('li')) item.hidden = !item.textContent.includes(localStorage.filter);
};
</script>`;

test('an HTML report runs its scripts, opens its links and asks about an address that a script made', { tag: '@smoke' }, async ({ page, context, instance }) => {
  await context.route(/^https:\/\/(code|shop)\.example\//, (route) => route.fulfill({ body: 'Another site' }));
  await page.clock.install();
  await openApp(page, instance);
  await preview(page, 'report.html', report);
  const view = page.frameLocator('iframe.html-preview');
  await view.getByLabel('Filter').fill('export');
  await expect(view.getByRole('listitem')).toHaveText(['Slow export']);
  // Its origin is its own, so it can't use the app around it.
  expect(await view.getByRole('list').evaluate(() => origin)).toBe('null');

  // A link that is written in the file opens at once.
  let tab = context.waitForEvent('page');
  await view.getByRole('link', { name: 'PR #214' }).click();
  await expect(await tab).toHaveURL('https://code.example/pull/214');
  await (await tab).close();

  // Half a second after it opened, it can load itself again. The next address
  // waits a second after the last one, and the question half a second for its
  // reader.
  await page.clock.fastForward(500);
  await view.getByRole('button', { name: 'Start again' }).click();
  await expect(view.getByRole('listitem')).toHaveText(['Slow export', 'Login fails']);
  await view.getByLabel('Filter').fill('export');
  await page.clock.fastForward(1000);
  await view.getByLabel('Order').fill('1042');
  await view.getByRole('button', { name: 'Find order' }).click();
  const question = page.getByRole('alertdialog', { name: 'Open shop.example?' });
  await expect(question).toContainText('https://shop.example/orders/1042');
  await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.clock.fastForward(500);
  tab = context.waitForEvent('page');
  await question.getByRole('button', { name: 'Open' }).click();
  await expect(await tab).toHaveURL('https://shop.example/orders/1042');
  await (await tab).close();

  // The report is as it was, and Escape in it closes the file.
  await expect(view.getByRole('listitem')).toHaveText(['Slow export']);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.locator('.attachment-title')).toBeFocused();
});

test('a page that writes itself anew keeps its links, and one that goes to another address goes nowhere and says why', async ({ page, context, instance, allowedConsoleErrors, browserName }) => {
  allowedConsoleErrors.push(/frame-src/);
  await context.route('https://code.example/**', (route) => route.fulfill({ body: 'Another site' }));
  await page.clock.install();
  await openApp(page, instance);
  await preview(page, 'steps.html', `<!doctype html><button onclick="document.write(next.innerHTML); document.close()">Next step</button>
    <template id="next"><a href="https://code.example/pull/214">PR #214</a><button onclick="location.href = 'https://code.example/pull/214'">Go to the PR</button></template>`);
  const view = page.frameLocator('iframe.html-preview');
  await view.getByRole('button', { name: 'Next step' }).click();
  const tab = context.waitForEvent('page');
  await view.getByRole('link', { name: 'PR #214' }).click();
  await expect(await tab).toHaveURL('https://code.example/pull/214');
  await (await tab).close();
  await page.clock.fastForward(1000);
  await view.getByRole('button', { name: 'Go to the PR' }).click();
  await expect(page.locator('#toast-region .toast').filter({ hasText: 'A preview can’t go to another address.' })).toBeVisible();
  // Chromium starts the page over.
  await expect(view.getByRole('button')).toHaveText(browserName === 'chromium' ? 'Next step' : 'Go to the PR');
});

test('a newer version of the file that shows waits until its reader asks for it', async ({ page, instance }) => {
  const upload = (content) => attachFile(instance.api, instance.projects[0].task.id, { name: 'plan.html', mimeType: 'text/html', content });
  const old = await upload('<h1>First plan</h1>');
  await openApp(page, instance);
  await page.locator('.attachment-title').click();
  const heading = page.frameLocator('iframe.html-preview').getByRole('heading');
  await expect(heading).toHaveText('First plan');
  await upload('<h1>Second plan</h1>');
  const removed = await instance.api.delete(`/api/attachments/${old.id}?expectedRevision=${old.revision}`, { headers: { 'Idempotency-Key': randomUUID() } });
  expect(removed.ok(), await removed.text()).toBeTruthy();
  const show = page.getByRole('dialog').getByRole('button', { name: 'Show new version' });
  await expect(show).toBeVisible();
  await expect(heading).toHaveText('First plan');
  await show.click();
  await expect(heading).toHaveText('Second plan');
});

/** Replace the page's frame with a copy for each way, and return what presses the button in the copy of one. */
async function showWays(page) {
  const centers = await page.evaluate(async (names) => {
    const frame = document.querySelector('iframe'), host = frame.parentElement;
    // Without the class, the app doesn't take them for the file it shows.
    const copies = names.map((name) => Object.assign(frame.cloneNode(), { name, className: '', style: 'width: 100%; height: 100%; border: 0' }));
    host.style.cssText = 'display: grid; grid-template-columns: repeat(10, 1fr); grid-auto-rows: 80px';
    host.replaceChildren(...copies);
    await Promise.all(copies.map((copy) => new Promise((resolve) => { copy.onload = resolve; })));
    return Object.fromEntries(copies.map((copy) => { const box = copy.getBoundingClientRect(); return [copy.name, [box.x + box.width / 2, box.y + box.height / 2]]; }));
  }, names);
  return (name) => page.mouse.click(...centers[name]);
}

// Firefox and WebKit have no Connection-Allowlist yet, and nothing else stops a
// call there. WebKit also connects ahead, for a hint and for a link that it then
// blocks. A browser that closes one of these takes it off this list, and out of
// what the guides say.
const waysOut = {
  chromium: [],
  firefox: ['rtc'],
  webkit: ['preconnect', 'rtc', 'rtcCandidate', 'framePreconnect', 'frameLink'],
};

test('an HTML preview reaches no other site, by all but the known ways that an unprotected page can', { tag: '@smoke' }, async ({ page, context, instance, browserName, browserErrors }) => {
  // The console tells of each way that the browser stops.
  browserErrors.stop();
  const [inside, outside] = await Promise.all([listen(), listen()]);
  const unprotected = createServer((request, response) => response.setHeader('Content-Type', 'text/html').end(request.url === '/' ? '<!doctype html><main><iframe src="/ways">' : waysPage(outside.urls)));
  try {
    await openApp(page, instance);
    await preview(page, 'ways-out.html', waysPage(inside.urls));
    const press = await showWays(page);
    for (const name of names) await press(name);
    // The same page without a policy, pressed later: when every way got out of
    // that one, those of the preview had their time too.
    await once(unprotected.listen(0, '127.0.0.1'), 'listening');
    const other = await context.newPage();
    await other.goto(`http://127.0.0.1:${unprotected.address().port}/`);
    const pressOutside = await showWays(other), last = names.at(-1);
    const waiting = expect.poll(() => waysIn(browserName).filter((name) => !outside.reached.has(name)), { message: 'ways that didn’t get out of the unprotected page', timeout: 20_000 });
    for (const name of names.slice(0, -1)) await pressOutside(name);
    await waiting.toEqual([last]);
    await pressOutside(last);
    await waiting.toEqual([]);
    expect(names.filter((name) => inside.reached.has(name)), 'ways out of the preview').toEqual(waysOut[browserName]);
  } finally {
    unprotected.close(); inside.close(); outside.close();
  }
});
