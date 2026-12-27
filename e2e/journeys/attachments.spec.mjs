// Attachments and their previews: Markdown, HTML, PDF and images.
import { readFileSync, readdirSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { test, expect, attachFile, openApp, signIn, holdResponses } from '../support/test.mjs';

const pdf = readFileSync(new URL('../support/fixtures/document.pdf', import.meta.url));
const png = readFileSync(new URL('../../frontend/icons/icon-192.png', import.meta.url));

async function attach(page, name, mimeType, content) {
  await page.locator('#attIn').setInputFiles({ name, mimeType, buffer: Buffer.from(content) });
}

test('the attachment preview traps focus, exposes details and restores its trigger', { tag: '@smoke' }, async ({ page, instance }) => {
  await openApp(page, instance);
  await attach(page, 'example.csv', 'text/csv', 'Name,Status\nExample,planning\n');
  await expect(page.locator('.attachment-title')).toHaveCount(1);
  await attach(page, 'second.txt', 'text/plain', 'Second file');
  await expect(page.locator('.attachment-title')).toHaveCount(2);
  const attachment = page.locator('.attachment-title').filter({ hasText: 'example.csv' });
  await expect(attachment).toBeVisible();
  await attachment.focus();
  await attachment.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('File 1 of', { exact: false })).toBeVisible();
  const details = dialog.getByRole('button', { name: 'File details' });
  await details.click();
  await expect(details).toHaveAttribute('aria-expanded', 'true');
  await expect(dialog.getByRole('heading', { name: 'File details', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close file preview' }).click();
  await expect(dialog).toBeHidden();
  await expect(attachment).toBeFocused();
});

test('a file has an address, which a link sent before leads to, and a tab of its own', { tag: '@smoke' }, async ({ page, context, instance }) => {
  const { task } = instance.projects[0], address = `${instance.url}/#/task/${task.taskKey}`;
  const { id } = await attachFile(instance.api, task.id, { name: 'plan.html', mimeType: 'text/html', content: '<h1>The plan</h1>' });
  const plan = tab => tab.getByRole('dialog', { name: 'plan.html' }), heading = tab => tab.frameLocator('iframe.html-preview').getByRole('heading', { name: 'The plan' });
  // The link is to the page itself, and its reader is signed out.
  await page.goto(`${instance.url}/api/attachments/${id}/preview/html`);
  await signIn(page, instance);
  await expect(heading(page)).toBeVisible();
  await expect(page).toHaveURL(`${address}?file=plan.html`);
  await expect(page).toHaveTitle(`plan.html · ${task.taskKey} · oneloop`);
  await page.reload();
  await expect(heading(page)).toBeVisible();

  const opened = context.waitForEvent('page');
  await plan(page).getByRole('link', { name: 'Open in new tab' }).click();
  const tab = await opened;
  await expect(heading(tab)).toBeVisible();
  await expect(tab).toHaveURL(`${address}?file=plan.html`);
  await tab.getByRole('button', { name: 'Close file preview' }).click();
  await expect(tab.getByRole('heading', { name: task.taskKey })).toBeFocused();
  await expect(tab).toHaveURL(address);
  await expect(plan(page)).toBeVisible();
});

test('every page, theme, icon and preview type loads from the embedded assets', async ({ page, instance }) => {
  const missing = [];
  page.on('response', response => { if (response.status() === 404) missing.push(response.url()); });
  await openApp(page, instance);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => Theme.set(theme), theme);
    for (const route of ['board', 'roadmap', 'knowledge', 'inbox', 'storage', 'profile', 'users', 'settings']) {
      await page.evaluate(route => App.nav(route), route);
      await expect(page.locator('.topbar h1')).toBeVisible();
      await expect(page.locator('.page-error')).toHaveCount(0);
    }
  }
  for (const name of readdirSync(new URL('../../frontend/icons/', import.meta.url))) {
    const response = await page.request.get(`${instance.url}/icons/${name}`);
    expect(response.ok(), name).toBe(true);
  }
  await page.evaluate(key => { location.hash = `#/task/${key}`; }, instance.projects[0].task.taskKey);
  await expect(page.locator('#attIn')).toBeAttached();
  // The server's file limits reach the client under the names it reads.
  await expect(page.locator('.attachment-upload')).toHaveAttribute('data-tip', /^Up to 25 MB/);
  expect(await page.evaluate(() => [DATA.limits.maxAvatarBytes, DATA.limits.maxAttachmentsPerTask])).toEqual([5 * 1024 * 1024, 25]);
  const files = [
    ['reader.md', 'text/markdown', Buffer.from('# Reader\n\n$x^2$\n\n```mermaid\nflowchart LR\n A-->B\n```'), '.markdown-body .katex'],
    ['document.pdf', 'application/pdf', pdf, '.pdf-surface canvas'],
    ['image.png', 'image/png', png, '.image-stage img'],
    ['notes.txt', 'text/plain', Buffer.from('Plain text preview'), '.file-dialog pre'],
    ['page.html', 'text/html', Buffer.from('<h1>Sandbox page</h1>'), '.html-preview'],
  ];
  for (const [name, mimeType, buffer, selector] of files) {
    await page.locator('#attIn').setInputFiles({ name, mimeType, buffer });
    await page.locator('.attachment-title').filter({ hasText: name }).click();
    await expect(page.locator(selector).first()).toBeVisible({ timeout: 15_000 });
    if (name === 'reader.md') await expect.poll(() => page.locator('.markdown-diagram img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
    if (name === 'page.html') await expect(page.frameLocator('.html-preview').getByRole('heading', { name: 'Sandbox page' })).toBeVisible();
    await page.getByRole('button', { name: 'Close file preview' }).click();
  }
  expect(missing).toEqual([]);
});

test('previews render under a policy that refuses HTML strings and inline style elements', async ({ page, instance, allowedConsoleErrors }) => {
  await page.addInitScript(() => { window.violations = []; document.addEventListener('securitypolicyviolation', event => window.violations.push(event.effectiveDirective)); });
  await openApp(page, instance);
  await attach(page, 'policy.md', 'text/markdown', '# Policy\n\n$x^2$\n\n```js\nconst answer = 42;\n```\n\n```mermaid\nsequenceDiagram\n A->>B: Hello\n```');
  await page.locator('.attachment-title').filter({ hasText: 'policy.md' }).click();
  await expect(page.locator('.markdown-body .katex')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.markdown-body code.hljs')).toBeVisible();
  await expect.poll(() => page.locator('.markdown-diagram img').evaluate(image => image.naturalWidth), { timeout: 15_000 }).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Close file preview' }).click();
  await attach(page, 'policy.pdf', 'application/pdf', pdf);
  await page.locator('.attachment-title').filter({ hasText: 'policy.pdf' }).click();
  await expect(page.locator('.pdf-surface canvas')).toBeVisible({ timeout: 15_000 });
  expect(await page.evaluate(() => window.violations)).toEqual([]);
  // Each browser reports the two probes below in its own words.
  allowedConsoleErrors.push(/TrustedHTML|Sink type mismatch|trusted-types|inline style|style-src-elem|Refused to apply a stylesheet/i);
  expect(await page.evaluate(() => { try { document.createElement('div').innerHTML = '<b>untrusted</b>'; return 'accepted'; } catch (error) { return error.name; } })).toBe('TypeError');
  expect(await page.evaluate(() => { const style = document.createElement('style'); style.textContent = 'body { visibility: hidden }'; document.head.append(style); return getComputedStyle(document.body).visibility; })).toBe('visible');
  await expect.poll(() => page.evaluate(() => window.violations)).toEqual(['require-trusted-types-for', 'style-src-elem']);
});

/** A PNG of `size` × `size` pixels of noise, which doesn't compress: about 120 KB for 200. */
function noisePng(size, seed) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type), data]), check = Buffer.alloc(4);
    length.writeUInt32BE(data.length); check.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, check]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc(size * (size * 3 + 1));
  for (let index = 0, state = seed; index < rows.length; index++) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    rows[index] = index % (size * 3 + 1) === 0 ? 0 : state >>> 24;
  }
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

test('a 3 MiB HTML report with embedded screenshots previews, and opens again from the cache', async ({ page, instance, browserName }) => {
  const shots = Array.from({ length: 20 }, (_, index) => `<h2>Step ${index + 1}</h2><img alt="Screenshot ${index + 1}" src="data:image/png;base64,${noisePng(200, index + 1).toString('base64')}">`);
  const report = `<!doctype html><title>Daily report</title>${shots.join('\n')}`;
  expect(report.length).toBeGreaterThan(3 * 1024 * 1024);
  const previews = [];
  page.on('requestfinished', request => { if (request.url().includes('/preview/html')) previews.push(request); });
  // Whether the server sent the page, rather than 304 for the browser's copy.
  // Chromium reports such a copy with no body, Firefox with its 304.
  const sentPage = async request => (await request.response()).status() !== 304 && (await request.sizes()).responseBodySize > 0;
  await openApp(page, instance);
  await attach(page, 'report.html', 'text/html', report);
  const title = page.locator('.attachment-title').filter({ hasText: 'report.html' });
  const view = page.frameLocator('iframe.html-preview');
  const shown = () => expect(view.getByRole('img', { name: 'Screenshot 20' })).toHaveJSProperty('naturalWidth', 200);
  await title.click();
  await shown();
  await expect.poll(() => previews.length).toBe(1);
  // WebKit reports the copy it checked with the server as a new response, so
  // only the other browsers show what the server sent.
  if (browserName === 'webkit') return;
  expect(await sentPage(previews[0])).toBe(true);

  // Opening the file again checks the browser's copy and downloads nothing.
  await page.getByRole('button', { name: 'Close file preview' }).click();
  await title.click();
  await shown();
  await expect.poll(() => previews.length).toBe(2);
  expect(await sentPage(previews[1])).toBe(false);

  // **Reload preview** gets a new copy.
  await page.getByRole('button', { name: 'Reload preview' }).click();
  await shown();
  await expect.poll(() => previews.length).toBe(3);
  expect(new URL(previews[2].url()).searchParams.get('reload')).toBe('1');
  expect(await sentPage(previews[2])).toBe(true);
});

test('a preview whose session ended says so in its frame', async ({ page, instance, allowedConsoleErrors }) => {
  allowedConsoleErrors.push(/status of 401|Unauthorized/);
  await openApp(page, instance);
  await attach(page, 'report.html', 'text/html', '<h1>Report</h1>');
  await page.locator('.attachment-title').click();
  const view = page.frameLocator('iframe.html-preview');
  await expect(view.getByRole('heading', { name: 'Report' })).toBeVisible();
  await page.context().clearCookies();
  await page.getByRole('button', { name: 'Reload preview' }).click();
  await expect(view.locator('main')).toMatchAriaSnapshot(`
    - main:
      - heading "Preview unavailable" [level=1]
      - paragraph: Your session has ended. Sign in to oneloop again.
      - paragraph: Reload the preview to try again.
  `);
});

test('Markdown strips app actions and SVG navigation while keeping math, diagrams and footnotes', async ({ page, instance }) => {
  await openApp(page, instance);
  const markdown = `# Safe reader\n\n$x^2$\n\nReference[^1]\n\n[^1]: Footnote\n\n<svg viewBox="0 0 100 20"><a href="https://example.invalid/svg"><path d="M0 0h100v20H0z"/></a></svg>\n<span tabindex="0" data-reorder-task="${instance.projects[0].task.taskKey}" data-reorder-file="anything" data-action="logout" data-action-keydown="logout" data-args="[]">Gadget</span>\n[External](https://example.invalid/)` + '\n\n```mermaid\nsequenceDiagram\n A->>B: $$x^2$$\n```' + '\n\n```mermaid\nflowchart LR\n A$$B-->C\n subgraph s$$\n C-->D$$E-->F$$G\n end\n```';
  await attach(page, 'gadget.md', 'text/markdown', markdown);
  await page.locator('.attachment-title').filter({ hasText: 'gadget.md' }).click();
  const body = page.locator('.markdown-body');
  await expect(body.locator('h1')).toHaveText('Safe reader');
  await expect(body.locator('[data-reorder-file],[data-reorder-task],[data-action],[data-action-keydown],[data-args],[tabindex],svg a')).toHaveCount(0);
  await expect(body.locator('.katex')).toBeVisible();
  await expect(body.locator('[data-footnote-ref]')).toBeVisible();
  const diagrams = body.locator('.markdown-diagram img');
  // Mermaid lays out each diagram in its own document, which a busy computer makes slow.
  await expect(diagrams).toHaveCount(2, { timeout: 15_000 });
  for (const diagram of await diagrams.all()) await expect.poll(() => diagram.evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
  // The sanitizer removes the HTML that Mermaid draws math with, so the label shows its text.
  expect(decodeURIComponent(await diagrams.first().getAttribute('src'))).toContain('x^2');
  // Dollar signs in node and subgraph names keep the diagram valid.
  expect(decodeURIComponent(await diagrams.last().getAttribute('src'))).toContain('A$$B');
  await expect(body.getByRole('link', { name: 'External' })).toHaveAttribute('target', '_blank');
  const url = page.url(), writes = [];
  page.on('request', r => { if (r.method() === 'POST') writes.push(r.url()); });
  await body.locator('svg').last().click();
  await page.keyboard.press('Home');
  await body.getByText('Gadget').click();
  await expect(page.locator('.confirmation-layer')).toHaveCount(0);
  expect(page.url()).toBe(url);
  expect(writes).toEqual([]);
});

test('Markdown in Arabic reads right to left, with its list on the right', async ({ page, instance }) => {
  await openApp(page, instance);
  await attach(page, 'دليل.md', 'text/markdown', '# دليل الفريق\n\nهذه فقرة عربية تنتهي بنقطة.\n\n- البند الأول\n- البند الثاني\n\nAn English paragraph.');
  await page.locator('.attachment-title').filter({ hasText: 'دليل.md' }).click();
  const body = page.locator('.markdown-body');
  // Where a text sits in its box: right-aligned when it reads right to left.
  const side = locator => locator.evaluate(element => {
    const range = document.createRange(), box = element.getBoundingClientRect();
    range.selectNodeContents(element);
    const line = range.getClientRects()[0];
    return Math.round(box.right - line.right) < Math.round(line.left - box.left) ? 'right' : 'left';
  });
  await expect(body.locator('p').first()).toHaveText('هذه فقرة عربية تنتهي بنقطة.');
  expect(await side(body.locator('p').first())).toBe('right');
  expect(await side(body.locator('li').first())).toBe('right');
  expect(await side(body.locator('p').last())).toBe('left');
  const list = await body.locator('ul').evaluate(element => { const style = getComputedStyle(element); return [style.direction, parseFloat(style.paddingRight) > 0, parseFloat(style.paddingLeft)]; });
  expect(list).toEqual(['rtl', true, 0]);
});

test('Markdown keeps renderer formatting and cannot borrow dialog classes', async ({ page, instance }) => {
  await openApp(page, instance);
  await attach(page, 'hostile.md', 'text/markdown', '<div data-action="nav" data-args="[&quot;users&quot;]" class="confirmation-layer scrim modal-wrap peek">Fake dialog</div>\n\n> [!NOTE]\n> Safe note\n\n```js\nconst value = 1;\n```');
  await page.locator('.attachment-title').click();
  const body = page.locator('.markdown-body');
  await expect(body).toBeVisible();
  await expect(body.locator('.confirmation-layer,.scrim,.modal-wrap,.peek,[data-action],[data-args]')).toHaveCount(0);
  await expect(body.locator('.markdown-alert')).toHaveCount(1);
  await expect(body.locator('.hljs')).toHaveCount(1);
  await expect(page.locator('[data-file-close]')).toBeVisible();
});

test('Markdown loads on demand and a dependency failure is local and retryable', async ({ page, instance, allowedConsoleErrors }) => {
  allowedConsoleErrors.push(/(?:ERR_FAILED|Failed to load resource|Loading failed).*katex(?:\.min)?\.js/);
  const preview = page.locator('.file-overlay:not([data-motion-exiting])');
  let mathRequests = 0;
  await page.route('**/vendor/katex/katex.min.js', route => ++mathRequests === 1 ? route.abort() : route.continue());
  await openApp(page, instance);
  const markdown = '# Lazy Markdown\n\n$x^2$\n\n> [!NOTE]\n> A note.\n\n```js\nconst value = 2;\n```\n\n<script>window.previewInjected=true</script>';
  await page.locator('#attIn').setInputFiles([
    { name: 'lazy.html', mimeType: 'text/html', buffer: Buffer.from('<h1>HTML preview</h1>') },
    { name: 'lazy.md', mimeType: 'text/markdown', buffer: Buffer.from(markdown) },
  ]);
  await expect(page.locator('.attachment-title').filter({ hasText: 'lazy.html' })).toBeVisible();
  expect(mathRequests).toBe(0);
  await page.locator('.attachment-title').filter({ hasText: 'lazy.html' }).click();
  await expect(page.locator('iframe.html-preview')).toBeVisible();
  expect((await page.locator('iframe.html-preview').boundingBox()).height).toBeGreaterThan(300);
  expect(mathRequests).toBe(0);
  await preview.locator('[data-file-close]').click();
  await page.locator('.attachment-title').filter({ hasText: 'lazy.md' }).click();
  await expect(preview.locator('.file-dialog [role="alert"]')).toContainText('Markdown preview could not load');
  await preview.locator('[data-view-source]').click();
  await expect(preview.locator('.html-source')).toHaveText(markdown);
  await preview.locator('[data-view-preview]').click();
  await preview.locator('.file-dialog').getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(preview.locator('.markdown-body h1')).toHaveText('Lazy Markdown');
  await expect(preview.locator('.markdown-body .katex')).toBeVisible();
  await expect(preview.locator('.markdown-alert-note')).toBeVisible();
  await expect(preview.locator('.markdown-body .hljs-keyword')).toHaveText('const');
  expect(await page.evaluate(() => window.previewInjected)).toBeUndefined();
  expect(mathRequests).toBe(2);
  await preview.locator('[data-file-close]').click();
  await page.locator('.attachment-title').filter({ hasText: 'lazy.md' }).click();
  await expect(preview.locator('.markdown-body h1')).toHaveText('Lazy Markdown');
  expect(mathRequests).toBe(2);
});

test('the PDF preview loads bundled assets from a deep app URL', async ({ page, context, instance }) => {
  await context.addCookies((await instance.api.storageState()).cookies);
  const assets = [];
  page.on('response', response => { if (new URL(response.url()).pathname.includes('/vendor/pdfjs/')) assets.push(response); });
  await page.goto(`${instance.url}/x/y#/task/${instance.projects[0].task.taskKey}`);
  await page.locator('#attIn').setInputFiles({ name: 'deep-path.pdf', mimeType: 'application/pdf', buffer: pdf });
  await page.locator('.attachment-title').filter({ hasText: 'deep-path.pdf' }).click();
  await expect(page.locator('.pdf-surface canvas')).toBeVisible({ timeout: 15_000 });
  const assetPath = response => new URL(response.url()).pathname.replace(/^\/v\/[a-f0-9]{64}(?=\/)/, '');
  for (const name of ['pdf.mjs', 'pdf.worker.mjs']) expect(assets.some(response => assetPath(response) === `/vendor/pdfjs/${name}` && response.ok())).toBe(true);
  expect(assets.every(response => assetPath(response).startsWith('/vendor/pdfjs/') && response.ok())).toBe(true);
});

test('a file list read before an upload finished neither hides the new file nor closes its preview', async ({ page, instance }) => {
  await openApp(page, instance);
  // The live update after the first upload reads the list, which is held
  // until the second upload has finished here and its preview is open.
  const read = await holdResponses(page, '**/api/tasks/*/attachments', { method: 'GET' });
  const dialog = page.getByRole('dialog');
  try {
    await attach(page, 'first.txt', 'text/plain', 'First file');
    await read.started;
    await attach(page, 'second.txt', 'text/plain', 'Second file');
    await expect(page.locator('.attachment-title')).toHaveCount(2);
    await page.evaluate(() => {
      window.__fewestFiles = 2;
      new MutationObserver(() => { window.__fewestFiles = Math.min(window.__fewestFiles, document.querySelectorAll('.attachment-title').length); })
        .observe(document.body, { childList: true, subtree: true });
    });
    await page.locator('.attachment-title').filter({ hasText: 'second.txt' }).click();
    await expect(dialog.getByText('File 2 of 2')).toBeVisible();
  } finally {
    // The list is read again after the held answer.
    const again = page.waitForResponse(response => response.request().method() === 'GET' && /\/attachments$/.test(response.url()));
    await read.release();
    await again;
  }
  await expect(dialog.locator('pre')).toHaveText('Second file');
  expect(await page.evaluate(() => window.__fewestFiles)).toBe(2);
});

test('files are dropped anywhere on the task, and move by mouse, touch and keyboard', async ({ page, instance, browserName }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { task } = instance.projects[0];
  await attachFile(instance.api, task.id, { name: 'first.txt', mimeType: 'text/plain', content: 'First' });
  await openApp(page, instance);
  const saved = async () => (await (await instance.api.get(`/api/tasks/${task.id}/attachments`)).json()).items.map(file => file.name);
  const files = await page.evaluateHandle(() => { const data = new DataTransfer(); data.items.add(new File(['Second'], 'second.txt', { type: 'text/plain' })); return data; });
  const activity = page.locator('.activity-feed');
  await activity.dispatchEvent('dragenter', { dataTransfer: files });
  await activity.dispatchEvent('dragover', { dataTransfer: files });
  await expect(page.locator('.task-page')).toHaveClass(/is-file-dragover/);
  await activity.dispatchEvent('drop', { dataTransfer: files });
  await expect(page.locator('.task-page')).not.toHaveClass(/is-file-dragover/);
  await expect.poll(saved).toEqual(['first.txt', 'second.txt']);
  // The upload's row turns into the file's.
  await expect(page.locator('.attachment-card')).toHaveCount(2);
  await expect(page.locator('.upload-row')).toHaveCount(0);
  const grip = name => page.getByRole('button', { name: `Reorder ${name}`, exact: true });
  /** From the middle of the first file's grip to just over the end of the second file. */
  const path = async name => {
    await page.locator('.attachment-card').last().hover();
    await page.locator('.attachment-card').first().hover();
    const from = await grip(name).boundingBox(), to = await page.locator('.attachment-card').last().boundingBox();
    return [{ x: from.x + from.width / 2, y: from.y + from.height / 2 }, { x: from.x + 40, y: to.y + to.height - 4 }];
  };
  const [from, to] = await path('first.txt');
  await page.mouse.move(from.x, from.y); await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await expect(page.locator('.sort-label')).toHaveText('first.txt');
  await page.mouse.up();
  await expect.poll(saved).toEqual(['second.txt', 'first.txt']);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await grip('first.txt').press('ArrowUp');
  await expect(grip('first.txt')).toBeFocused();
  await expect.poll(saved).toEqual(['first.txt', 'second.txt']);
  if (browserName !== 'chromium') return;
  // CDP supplies native touch input. Where nothing hovers, the grip stands in the row, over the link that is the whole row.
  await page.setViewportSize({ width: 390, height: 844 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'hover', value: 'none' }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await expect(grip('first.txt')).toHaveCSS('opacity', '1');
  const [start, end] = await path('first.txt');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
  for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x + (end.x - start.x) * i / 8, y: start.y + (end.y - start.y) * i / 8 }] });
  await expect(page.locator('.sort-label')).toHaveText('first.txt');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(saved).toEqual(['second.txt', 'first.txt']);
});

test('an attachment response survives task projection replacement', async ({ page, instance }) => {
  await attachFile(instance.api, instance.projects[0].task.id, { name: 'retained.txt', mimeType: 'text/plain', content: 'Hello world!' });
  await openApp(page, instance, 'inbox');
  const taskKey = instance.projects[0].task.taskKey;
  await page.evaluate(key => { window.__attachmentTaskBefore = window.DATA.tasks.find(item => item.id === key); }, taskKey);
  const held = await holdResponses(page, '**/api/tasks/*/attachments');
  try {
    await page.goto(`${instance.url}/#/task/${taskKey}`);
    await held.started;
    await expect.poll(() => page.evaluate(key => window.DATA.tasks.find(item => item.id === key) !== window.__attachmentTaskBefore, taskKey)).toBeTruthy();
  } finally { await held.release(); }
  await expect(page.locator('.attachment-card')).toHaveCount(1);
  await expect(page.locator('.attachment-title')).toHaveAttribute('data-tip', 'retained.txt');
});
