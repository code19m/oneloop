// Sight, the live page of the Claude Code plugin. The Captain serves it with a small
// local server and writes only its cards; here the test answers for both, and the
// clock moves only when the test says so.
import { readFileSync } from 'node:fs';
import { test, expect, scan } from '../support/test.mjs';

// Rows open at once, so a position measured after a click is final.
test.use({ contextOptions: { reducedMotion: 'reduce' } });

const folder = new URL('../../plugins/claude-code/skills/sight/', import.meta.url);
const files = Object.fromEntries(['page.html', 'sight.html'].map(name => [name, readFileSync(new URL(name, folder), 'utf8')]));
const url = 'http://127.0.0.1:8400/page.html';
const NOW = Date.parse('2026-09-27T12:00:00Z');
const ago = minutes => new Date(NOW - minutes * 60_000).toISOString();

const plan = {
  group: 'needs_you', key: 'APP-42', title: 'Hold items during checkout', who: 'Mate', state: 'in its session', stage: 'plan', since: ago(75),
  problem: 'Two customers can pay for the same last item.', links: [{ label: 'Plan', url: 'https://tasks.example.com/plan' }],
};
const question = {
  group: 'needs_you', key: null, title: 'Checkout and refunds clash', needs: 'Ship checkout or refunds first?', since: ago(12),
  problem: 'Both change </script><b>payments</b> & $& "totals".',
  replies: [{ label: 'Checkout first', text: 'Ship checkout first, then refunds.' }, { label: 'Refunds first', text: 'Ship refunds first.' }],
};
const map = {
  group: 'running', key: 'APP-51', title: 'Courier map', who: 'Mate', state: 'writing the map', stage: 'build', since: ago(180),
  problem: 'Buyers call to ask where the courier is.', links: [{ label: 'Task', url: 'https://tasks.example.com/#/task/51' }],
};
const server = { group: 'waiting', key: 'APP-37', title: 'New photo server', who: 'Lee', state: 'server access', stage: 'review', since: ago(3000), problem: 'The photo disk is full.' };
const shipped = { group: 'shipped', key: 'APP-30', title: 'Sign-in by SMS code', since: ago(300) };
const running = count => Array.from({ length: count }, (_, index) =>
  ({ ...map, key: `APP-${100 + index}`, title: `Running task ${index}`, since: ago(10 + index) }));

/**
 * Opens Sight on `cards`. `write` changes its data file and `online` stops or starts its
 * server; `poll` moves the clock until the page has asked for the file again.
 */
async function openSight(page, cards) {
  let data, up = true, reads = 0;
  const write = value => { data = typeof value === 'string' ? value : value.map(card => `${JSON.stringify(card)}\n`).join(''); };
  write(cards);
  await page.clock.install({ time: NOW });
  await page.clock.pauseAt(NOW + 1000);
  await page.route('http://127.0.0.1:8400/**', route => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (name === 'sight.jsonl') reads++;
    if (!up) return route.abort('connectionrefused');
    const contentType = `text/${name.endsWith('.html') ? 'html' : 'plain'}; charset=utf-8`;
    return route.fulfill({ body: name === 'sight.jsonl' ? data : files[name], contentType, headers: { 'Last-Modified': new Date(NOW).toUTCString() } });
  });
  await page.goto(url);
  const poll = async () => {
    const before = reads;
    await expect(async () => { await page.clock.runFor(2000); expect(reads).toBeGreaterThan(before); }).toPass();
  };
  return { write, poll, online: value => { up = value; } };
}
const row = (page, title) => page.locator('.it', { hasText: title });
const top = locator => locator.evaluate(element => element.getBoundingClientRect().top);
const scrollTo = locator => locator.evaluate(element => window.scrollTo(0, element.getBoundingClientRect().top + window.scrollY - 60));

test('Sight draws the cards, what needs you first, and follows their file', { tag: '@smoke' }, async ({ page }) => {
  await page.setViewportSize({ width: 672, height: 600 });
  const sight = await openSight(page, []);
  await expect(page.locator('.sum')).toHaveText(/^No work right now/);
  sight.write([shipped, map, server, question, plan]);
  await sight.poll();
  await expect(page.locator('.gh')).toHaveText(['Needs you', 'Running', 'Waiting', /^Shipped/]);
  await expect(page).toHaveTitle('(2) Sight');
  await expect(page.locator('.at')).toHaveText('Live · changed 12:00');
  // The one that waits longest comes first, and an own question is its row's headline.
  await expect(page.locator('.needs_you .q')).toHaveText([plan.title, question.needs]);
  await expect(row(page, server.title).locator('.late')).toHaveText('2 days');
  expect(await page.locator('.ti path').evaluateAll(paths => paths.filter(path => !path.getAttribute('d')).length), 'icons that page.html lacks').toBe(0);

  await page.getByRole('button', { name: `Details: ${question.title}` }).click();
  await expect(page.getByText(question.problem)).toBeVisible();
  await page.getByRole('button', { name: `Details: ${map.title}` }).click();
  await expect(row(page, map.title).getByRole('link', { name: 'Task' })).toHaveAttribute('href', map.links[0].url);

  // The row being read stays open, focused and where it is, even under a new title.
  await page.getByRole('button', { name: `Details: ${map.title}` }).focus();
  await scrollTo(row(page, map.title));
  const before = await top(row(page, map.title));
  const more = [1, 2, 3].map(index => ({ ...plan, key: `APP-7${index}`, title: `New plan ${index}` }));
  sight.write([...more, plan, question, { ...map, title: 'Live courier map' }, server, shipped]);
  await sight.poll();
  const renamed = page.getByRole('button', { name: 'Details: Live courier map' });
  await expect(renamed).toBeFocused();
  await expect(renamed).toHaveAttribute('aria-expanded', 'true');
  expect(Math.abs(await top(row(page, 'Live courier map')) - before)).toBeLessThan(2);
});

test('Sight reads the times that the board gives, in Unix seconds', async ({ page }) => {
  const board = minutes => Date.parse(ago(minutes)) / 1000;
  await openSight(page, [{ ...map, since: board(180) }, { ...server, since: board(3000) },
    { ...shipped, since: board(300) }, { ...shipped, key: 'APP-29', title: 'Shipped last week', since: board(10_000) }]);
  await expect(row(page, map.title).locator('.a')).toHaveText('3 h');
  await expect(row(page, map.title).locator('.a')).toHaveAttribute('title', '2026-09-27 09:00');
  await expect(row(page, server.title).locator('.late')).toHaveText('2 days');
  await expect(page.locator('.sum .shipped')).toHaveText('1Shipped');
});

test('Sight says when it is offline or its data is broken, and keeps the cards', async ({ page, allowedConsoleErrors }) => {
  allowedConsoleErrors.push(/sight\.jsonl/);
  const status = page.getByRole('status'), age = row(page, map.title).locator('.a');
  const sight = await openSight(page, '{"group": "running", "ti');
  await expect(page.getByText('Waiting for the Captain')).toBeVisible();
  await sight.poll();
  await expect(status).toHaveText('Data error');
  sight.write([map]);
  await sight.poll();
  await expect(age).toHaveText('3 h');
  await expect(status).toBeEmpty();

  sight.online(false);
  await sight.poll();
  await expect(status).toHaveText('Offline');
  await expect(page.locator('.at')).toHaveText('Offline · changed 12:00');
  await page.clock.fastForward(3_600_000);
  await expect(age).toHaveText('4 h');
  sight.online(true);
  await sight.poll();
  await expect(status).toBeEmpty();

  for (const broken of ['null\n', `${JSON.stringify({ ...map, links: {} })}\n`]) {
    sight.write(broken);
    await sight.poll();
    await sight.poll();
    await expect(status).toHaveText('Data error');
    sight.write([map, shipped]);
    await sight.poll();
    await expect(status).toBeEmpty();
    await expect(row(page, map.title)).toBeVisible();
  }
});

test('Sight does not jump when the row being read ships or the first row changes group', async ({ page }) => {
  await page.setViewportSize({ width: 672, height: 600 });
  const cards = [...running(12), ...running(8).map(card => ({ ...card, key: `APP-2${card.key.slice(-2)}`, group: 'waiting', title: card.title.replace('Running', 'Waiting') }))];
  const change = (title, group) => cards.map(card => card.title === title ? { ...card, group } : card);
  const sight = await openSight(page, cards), scrolled = () => page.evaluate(() => window.scrollY);
  await page.getByRole('button', { name: 'Details: Running task 5' }).click();
  await scrollTo(row(page, 'Running task 5'));
  const before = await scrolled();
  expect(before).toBeGreaterThan(100);
  sight.write(change('Running task 5', 'shipped'));
  await sight.poll();
  await expect(page.locator('.sum .shipped')).toHaveText('1Shipped');
  expect(Math.abs(await scrolled() - before)).toBeLessThan(2);

  sight.write(cards);
  await sight.poll();
  await expect(page.locator('.sum .shipped')).toHaveCount(0);
  await scrollTo(row(page, 'Running task 11'));
  const waiting = await top(row(page, 'Waiting task 2'));
  sight.write(change('Running task 11', 'needs_you'));
  await sight.poll();
  await expect(page.locator('.sum .needs_you')).toHaveText('1Needs you');
  // Only the row that left makes a difference.
  expect(Math.abs(await top(row(page, 'Waiting task 2')) - waiting)).toBeLessThan(100);
});

test('an answer in Sight is copied, and focus stays on its card when that moves', async ({ page }) => {
  await page.addInitScript(() => {
    window.copied = [];
    window.addEventListener('copy', event => window.copied.push(event.clipboardData.getData('text/plain')));
  });
  const sight = await openSight(page, [question, map]), status = page.getByRole('status');
  await page.getByRole('button', { name: `Details: ${question.title}` }).click();
  const answer = page.getByRole('button', { name: 'Checkout first' });
  await expect(answer).toHaveAttribute('title', question.replies[0].text);
  await answer.click();
  await expect(status).toHaveText('Copied. Paste it in the chat');
  expect(await page.evaluate(() => window.copied)).toEqual([question.replies[0].text]);
  await page.clock.runFor(3000);
  await expect(status).toBeEmpty();

  await page.evaluate(() => { document.execCommand = () => false; navigator.clipboard.writeText = () => Promise.reject(new Error('refused')); });
  await answer.click();
  await expect(status).toHaveText('Couldn’t copy');

  await answer.focus();
  const { needs, replies, ...rest } = question;
  sight.write([{ ...rest, group: 'running', who: 'Captain' }, map]);
  await sight.poll();
  await expect(answer).toHaveCount(0);
  await expect(page.getByRole('button', { name: `Details: ${question.title}` })).toBeFocused();
});

test('Sight is accessible in both themes', async ({ page }) => {
  await openSight(page, [plan, question, map, server, shipped, { group: 'down', name: 'api', version: 'a1b2c3d', since: ago(4) }]);
  // The scan waits on timers of its own.
  await page.clock.resume();
  await page.locator('.gh .ch').click();
  await page.getByRole('button', { name: `Details: ${question.title}` }).click();
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    await scan(page, `Sight in ${colorScheme}`);
  }
});

test('Sight fits narrow screens, very long words too', async ({ page }) => {
  const long = { ...map, title: 'Ж'.repeat(90), state: 'long'.repeat(30), problem: `/usr/local/${'path'.repeat(60)}` };
  await openSight(page, [plan, question, long, server]);
  await page.locator('.running .ch').click();
  for (const width of [320, 375, 672]) {
    await page.setViewportSize({ width, height: 800 });
    const wide = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('.box, .box .m, .box dd')]
      .filter(element => element.clientWidth && element.scrollWidth > element.clientWidth + 1).map(element => element.className || element.tagName));
    expect(wide, `cut off at ${width} px`).toEqual([]);
  }
});

test('Sight drawn in the chat sends an answer as a message', async ({ page }) => {
  const data = { now: new Date(NOW).toISOString(), updated: '12:00', cards: [question, map] };
  await page.setContent(files['sight.html'].replace('{"__SIGHT_DATA__":true}', () => JSON.stringify(data).replaceAll('<', '\\u003c'))
    .replace('<style>', '<script>window.sent = []; window.sendPrompt = text => window.sent.push(text);</script><style>'));
  await expect(page.locator('.at')).toHaveText('12:00');
  await expect(row(page, map.title).locator('.a')).toHaveText('3 h');
  await page.getByText(question.needs).click();
  await page.getByRole('button', { name: 'Refunds first' }).click();
  expect(await page.evaluate(() => window.sent)).toEqual([question.replies[1].text]);
});
