// views/app/attachments.js: attachments, their previews, retention, drag and drop and limits.
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootApp, deferred, waitFor, settle } = require('../../support/dom.cjs');
const { ApiError } = require('../../../src/data/api-client.js');
const { createReadController } = require('../../../src/data/read-controller.js');

const receipt = '<style>h1{color:blue}</style><h1>Receipt</h1><script>parent.evil=true</script><img src="https://example.invalid/pixel" onerror="alert(1)"><a href="https://example.invalid">Leave</a><iframe srcdoc="bad"></iframe><meta http-equiv="refresh" content="0;url=https://example.invalid"><form action="https://example.invalid"><input value="Visible field"><button>Submit</button></form>';

/** An attachment as the server lists it. */
const serverFile = (id, name, previewKind, overrides = {}) => ({ id, name, size: 10, mediaType: 'application/octet-stream', previewKind, isEphemeral: false, uploadedBy: 'taylorwu', uploadedAt: 1, lastAccessedAt: 1, state: 'available', revision: 1, contentUrl: `/content/${id}`, sourceUrl: `/source/${id}`, downloadUrl: `/download/${id}`, ...overrides });

/** Send the live hint of a change to the files of BIR-079 made elsewhere, as the event stream does. */
const filesChanged = t => t.events.at(-1).emit('hint', { kind: 'activity.changed', projectId: 'p1', taskId: 'bir-079', entityType: 'attachment', entityId: 'changed-file' });

/** A task page whose server lists `files`; `contents` maps a file's source address to its text. */
async function withServerFiles(files, contents = {}, options = {}) {
  const t = bootApp({ route: 'task/BIR-079', api: { attachments: async () => ({ items: files }) }, setup: w => { w.fetch = async url => ({ ok: true, arrayBuffer: async () => new TextEncoder().encode(contents[url] ?? '').buffer }); }, ...options });
  const task = t.D.tasks.find(item => item.id === 'BIR-079');
  await waitFor(() => (task.attachments || []).length === files.length, 'the server lists the files');
  return { ...t, task };
}

/** A task page with an HTML receipt and a text file. */
async function withFiles(options = {}) {
  const t = await withServerFiles([serverFile('receipt', 'receipt-preview.html', 'html'), serverFile('notes', 'notes.txt', 'text')], { '/source/receipt': receipt, '/source/notes': 'notes' }, options);
  return { ...t, file: t.task.attachments[0], other: t.task.attachments[1] };
}

/** Add an image attachment record and repaint the task. */
function withImage(t) {
  const image = { id: 'image', name: 'image.png', size: 10, type: 'image/png', previewKind: 'image', ephemeral: false, state: 'available', revision: 1, url: '/content/image', contentUrl: '/content/image', downloadUrl: '/download/image' };
  t.task.attachments.push(image); t.A.refresh();
  return image;
}
/** The rows of the menu of the file `id`, which this opens. */
function fileMenu(t, id) {
  t.d.querySelector(`[data-attachment-id="${id}"] .attachment-menu-button`).click();
  return [...t.d.querySelectorAll('#overlay-root > .menu button')];
}
const pressIn = (rows, label) => rows.find(row => row.textContent.trim() === label).click();

/** Settle the last waiting call of the API's `method` with `value`. */
const answerLast = (t, method, value) => { t.calls.filter(call => call.method === method && !call.settled).at(-1).resolve(value); return settle(); };

const withoutBoardAccess = t => {
  t.D.users.find(u => u.id === 'taylorwu').admin = false;
  t.D.projects[0].members.find(m => m.userId === 'taylorwu').permissions = [];
};

test('HTML attachments keep their file name and preview in a frame of their own with a source view', async () => {
  const { d, A, task, file } = await withFiles();
  assert.equal(file.name, 'receipt-preview.html');
  assert(task.attachments.every(f => f.ephemeral === false)); assert(!d.querySelector('[name=uploadEphemeral]'));
  assert(d.querySelector('.attachment-title').textContent === 'receipt-preview.html'); assert.equal(d.querySelector('.attachment-title').getAttribute('aria-label'), 'receipt-preview.html');
  file.htmlPreviewUrl = '/api/attachments/receipt/preview/html';
  A.previewAttachment(task.id, file.id);
  await waitFor(() => d.querySelector('.html-preview'), 'the preview loads');
  const frame = d.querySelector('.html-preview');
  assert.equal(new URL(frame.src).pathname, '/api/attachments/receipt/preview/html');
  assert.equal(d.querySelector('[data-file-meta]').textContent, 'BIR-079 · HTML · 10 B');
  assert(d.querySelector('.file-info').hidden);
  const detailsButton = d.querySelector('[data-file-details]');
  detailsButton.click(); assert(!d.querySelector('.file-info').hidden); assert.equal(detailsButton.getAttribute('aria-expanded'), 'true'); assert.equal(d.querySelector('.html-preview'), frame);
  detailsButton.click(); assert(d.querySelector('.file-info').hidden);
  d.querySelector('[data-html-source]').click(); assert(d.querySelector('.document-preview').hidden);
  await waitFor(() => d.querySelector('.html-source').textContent.includes('<script>'), 'the source shows'); assert(!d.querySelector('.html-source script'));
  d.querySelector('[data-html-rendered]').click(); assert(!frame.closest('.document-preview').hidden);
  assert(!d.querySelector('#attachment-display-name')); assert.equal(d.querySelector('[data-file-download]').download, 'receipt-preview.html'); assert.equal(d.querySelector('#file-preview-title').textContent, 'receipt-preview.html');
});

test('the retention of one file changes in the file view and its row, and keeps an open reply', async () => {
  const t = await withFiles();
  const { d, A, task, file, other } = t;
  const retentionSaves = () => JSON.parse(JSON.stringify(t.calls.filter(call => call.method === 'updateAttachment').map(call => call.args)));
  A.previewAttachment(task.id, file.id);
  A.setAttachmentTemporary(task.id, file.id, true); assert(file.ephemeral); assert.equal(other.ephemeral, false); assert.equal(d.querySelector('[data-file-ephemeral]').getAttribute('aria-checked'), 'true');
  assert.deepEqual(retentionSaves(), [['receipt', { isEphemeral: true, expectedRevision: 1 }]]);
  await answerLast(t, 'updateAttachment', serverFile('receipt', 'receipt-preview.html', 'html', { isEphemeral: true, revision: 2 }));
  d.querySelector('[data-file-close]').click();
  const image = withImage(t);
  const temporary = () => !d.querySelector(`[data-attachment-id="${image.id}"] .attachment-temporary`).hidden, title = d.querySelector(`[data-attachment-id="${image.id}"] .attachment-title`); title.focus();
  A.setAttachmentTemporary(task.id, image.id, true);
  assert(temporary()); assert.equal(d.activeElement, title);
  await answerLast(t, 'updateAttachment', serverFile('image', 'image.png', 'image', { isEphemeral: true, revision: 2 }));
  A.setAttachmentTemporary(task.id, image.id, false); assert(!temporary());
  await answerLast(t, 'updateAttachment', serverFile('image', 'image.png', 'image', { revision: 3 }));
  (task.comments ||= []).push({ id: 'retention-reply-root', who: 'taylorwu', ts: Date.now(), text: 'Keep this conversation', mentions: [], parentId: null }); A.refresh();
  A.replyComment(task.id, 'retention-reply-root');
  const replyInput = d.getElementById('cmtIn'); replyInput.value = 'Unsent reply stays here'; replyInput.focus();
  A.setAttachmentTemporary(task.id, image.id, true);
  assert.strictEqual(d.getElementById('cmtIn'), replyInput); assert.equal(replyInput.value, 'Unsent reply stays here'); assert.equal(d.activeElement, replyInput);
});

test('the menu of a file downloads it, changes its retention and deletes it', async () => {
  const t = await withServerFiles([serverFile('notes', 'notes.txt', 'text')], {}, { actions: true });
  const saves = () => t.calls.filter(call => call.method === 'updateAttachment'), labels = () => { const rows = fileMenu(t, 'notes').map(row => row.textContent.trim()); t.A.closeOverlays(); return rows; };
  let saved; t.w.addEventListener('click', event => { const link = event.target.closest('a[download]'); if (link) { saved = [link.getAttribute('href'), link.download]; event.preventDefault(); } });
  pressIn(fileMenu(t, 'notes'), 'Download'); assert.deepEqual(saved, ['/download/notes', 'notes.txt']);
  for (const [index, expected] of [true, false, true].entries()) {
    assert.deepEqual(labels(), ['Download', expected ? 'Make temporary' : 'Make permanent', 'Delete']);
    pressIn(fileMenu(t, 'notes'), expected ? 'Make temporary' : 'Make permanent');
    assert.equal(saves().length, index + 1); assert.equal(saves().at(-1).args[1].isEphemeral, expected); assert.equal(t.d.querySelector('.attachment-temporary').hidden, !expected);
    await answerLast(t, 'updateAttachment', serverFile('notes', 'notes.txt', 'text', { isEphemeral: expected, revision: index + 2 }));
  }
  pressIn(fileMenu(t, 'notes'), 'Delete'); assert.match(t.d.querySelector('.confirmation-layer').textContent, /Delete attachment\?/);
});

test('Office and binary files only download, and images show a thumbnail', async () => {
  const t = await withServerFiles(['docx', 'xlsx', 'pptx', 'zip', 'exe'].map(ext => serverFile(ext, `report.${ext}`, null)), {}, { actions: true });
  const { w, d } = t;
  for (const link of d.querySelectorAll('.attachment-title')) {
    let followed; w.addEventListener('click', event => { followed = !event.defaultPrevented; event.preventDefault(); }, { once: true });
    link.click(); assert(followed, 'the browser downloads it'); assert.equal(link.download, link.textContent); assert(!d.querySelector('.file-dialog'));
  }
  withImage(t);
  assert(d.querySelector('.attachment-thumbnail img'));
});

test('file details show the upload time and a positioned retention tooltip that dismisses', async () => {
  const t = await withFiles();
  const { w, d, A, task } = t;
  const image = withImage(t);
  image.uploadedAt = new Date('2025-06-06T23:00:21Z').getTime(); A.previewAttachment(task.id, image.id);
  assert.match(d.querySelector('.file-info').textContent, /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/); assert(!d.querySelector('.file-retention-note'));
  d.querySelector('[data-file-details]').click();
  const help = d.querySelector('.retention-help button');
  help.getBoundingClientRect = () => ({ left: 940, right: 968, top: 600, bottom: 628, width: 28, height: 28 });
  d.querySelector('.file-info').getBoundingClientRect = () => ({ top: 100, bottom: 750, height: 650 });
  Object.defineProperties(d.querySelector('#retention-help-text'), { offsetWidth: { value: 240 }, offsetHeight: { value: 61 } });
  help.click(); assert.equal(help.getAttribute('aria-expanded'), 'true'); assert(d.querySelector('[role=tooltip]').textContent.includes('storage is low'));
  const tip = d.querySelector('#retention-help-text'); assert(!tip.closest('.file-info')); assert.equal(tip.style.left, '728px'); assert.equal(tip.style.top, '636px');
  help.getBoundingClientRect = () => ({ left: 940, right: 968, top: 720, bottom: 748, width: 28, height: 28 }); w.dispatchEvent(new w.Event('resize')); assert.equal(tip.style.top, '651px');
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); assert(tip.hidden); assert(d.querySelector('.file-dialog'));
  help.click(); d.querySelector('[data-file-retention]').dispatchEvent(new w.Event('pointerdown', { bubbles: true })); assert(tip.hidden);
  help.click(); d.querySelector('[data-file-details]').click(); assert(tip.hidden);
  d.querySelector('[data-file-close]').click(); assert(!tip.isConnected);
});

test('image previews fit every size without upscaling and zoom only on modified wheel or buttons', async () => {
  const t = await withFiles();
  const { w, d, A, task } = t;
  const image = withImage(t);
  A.previewAttachment(task.id, image.id);
  const stage = d.querySelector('.image-stage'), img = stage.querySelector('img');
  Object.defineProperties(stage, { clientWidth: { value: 800, configurable: true }, clientHeight: { value: 500, configurable: true } });
  for (const [width, height] of [[16, 16], [12000, 8000], [100, 12000], [12000, 100]]) {
    Object.defineProperties(img, { naturalWidth: { value: width, configurable: true }, naturalHeight: { value: height, configurable: true } }); img.onload();
    assert(parseFloat(img.style.width) <= 752); assert(parseFloat(img.style.height) <= 452); assert(parseFloat(img.style.width) <= width); assert(!d.querySelector('.image-canvas').hidden);
  }
  const wheel = (target, options = {}) => { const event = new w.WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true, ...options }); target.dispatchEvent(event); return event; };
  const fitted = parseFloat(img.style.width);
  assert(!wheel(stage).defaultPrevented); assert.equal(parseFloat(img.style.width), fitted);
  assert(wheel(stage, { ctrlKey: true }).defaultPrevented); assert(parseFloat(img.style.width) > fitted);
  assert(wheel(stage, { metaKey: true, deltaY: 100 }).defaultPrevented); assert.equal(parseFloat(img.style.width), fitted);
  assert(!wheel(stage, { ctrlKey: true, deltaY: 0, deltaX: 100 }).defaultPrevented); assert(!wheel(d.querySelector('.file-info'), { ctrlKey: true }).defaultPrevented);
  assert(wheel(stage, { metaKey: true, deltaMode: 1, deltaY: -3 }).defaultPrevented); assert(parseFloat(img.style.width) > fitted); d.querySelector('[data-image-fit]').click();
  for (let i = 0; i < 30; i++) wheel(stage, { ctrlKey: true, deltaY: -10000 });
  assert(d.querySelector('[data-image-in]').disabled); assert(wheel(stage, { ctrlKey: true }).defaultPrevented);
  for (let i = 0; i < 30; i++) wheel(stage, { metaKey: true, deltaMode: 2, deltaY: 1 });
  assert(d.querySelector('[data-image-out]').disabled); d.querySelector('[data-image-fit]').click();
  for (let i = 0; i < 20; i++) d.querySelector('[data-image-in]').click();
  assert(d.querySelector('[data-image-in]').disabled); d.querySelector('[data-image-fit]').click(); assert(!d.querySelector('[data-image-in]').disabled);
  img.onerror(); assert(stage.textContent.includes('could not be displayed')); assert(d.querySelector('[data-image-in]').disabled); assert(d.querySelector('[data-file-download]'));
  d.querySelector('[data-file-close]').click(); assert(!d.querySelector('#app').inert); assert(!wheel(stage, { ctrlKey: true }).defaultPrevented);
});

test('retention changes require board access while previews stay readable', async () => {
  const t = await withFiles();
  const { d, A, task, file } = t;
  withoutBoardAccess(t);
  assert.equal(A.setAttachmentTemporary(task.id, file.id, true), false);
  file.htmlPreviewUrl = '/api/attachments/receipt/preview/html';
  A.previewAttachment(task.id, file.id); assert(!d.querySelector('#attachment-display-name')); assert(!d.querySelector('[data-file-ephemeral]')); await waitFor(() => d.querySelector('.html-preview'), 'the preview loads');
  assert(!d.querySelector('.attachment-count')); assert(!d.querySelector('.file-history'));
});

test('a file cleaned up for space keeps its place without its link', async () => {
  const t = await withFiles({ actions: true }), { d, A, task, other } = t;
  const order = task.attachments.map(f => f.id).join(',');
  // As the server lists a temporary file that storage cleanup removed.
  other.state = 'cleaned'; A.refresh();
  assert.equal(task.attachments.map(f => f.id).join(','), order);
  const cleaned = d.querySelector(`[data-attachment-id="${other.id}"]`);
  assert(cleaned.textContent.includes('Cleaned up')); assert(!cleaned.querySelector('a')); assert(cleaned.querySelector('.attachment-temporary') === null);
  assert.deepEqual(fileMenu(t, other.id).map(row => row.textContent.trim()), ['Delete'], 'which is all that is left to do'); A.closeOverlays();
  A.previewAttachment(task.id, other.id); assert(!d.querySelector('.file-dialog'));
});

test('legacy bidirectional file names are isolated in rows', () => {
  const { d, A, D } = bootApp({ route: 'task/BIR-079' });
  const task = D.tasks.find(item => item.id === 'BIR-079');
  const legacy = { id: 'legacy-bidi', name: 'Invoice‮fdp.exe', size: 4, url: 'blob:legacy', state: 'available' };
  (task.attachments ||= []).push(legacy); A.refresh();
  const row = d.querySelector('[data-attachment-id="legacy-bidi"]');
  assert(row); assert.equal(row.querySelector('.attachment-title').dataset.tip, 'Invoicefdp.exe'); assert(row.querySelector('bdi.attachment-name-base'));
  assert(!row.outerHTML.includes('‮'));
});

test('files with duplicate names stay separate attachments with download links', async () => {
  const t = await withServerFiles([serverFile('first', 'example.csv', 'text'), serverFile('second', 'example.csv', 'text')]);
  // Whoever can't change files has no menu, only the link in its place.
  withoutBoardAccess(t); t.A.refresh();
  assert.deepEqual([...t.d.querySelectorAll('a.file-download[download="example.csv"]')].map(link => link.getAttribute('href')), ['/download/first', '/download/second']);
});

test('a task holds at most 25 files, uploads them as permanent and previews text safely', async () => {
  const t = await withServerFiles(Array.from({ length: 24 }, (_, i) => serverFile('existing' + i, 'existing.txt', null)), { '/source/sample': 'name,value\n"hello, world",<script>' });
  const { w, d, A, task } = t;
  A.attachFiles(task.id, { files: [new w.File(['name,value\n"hello, world",<script>'], 'sample.txt', { type: 'text/plain' })], value: '' });
  const upload = t.calls.find(call => call.method === 'uploadAttachment'); assert.equal(upload.args[1].ephemeral, false);
  upload.resolve(serverFile('sample', 'sample.txt', 'text')); await settle();
  assert.equal(d.querySelectorAll('.attachment-card').length, 25);
  A.previewAttachment(task.id, 'sample');
  await waitFor(() => d.querySelector('.file-preview-content pre'), 'the text loads');
  assert(d.querySelector('.file-preview-content pre').textContent.includes('hello, world')); assert(!d.querySelector('.file-preview-content script'));
  d.querySelector('[data-file-close]').click();
  A.attachFiles(task.id, { files: [new w.File(['x'], 'overflow.txt', { type: 'text/plain' })], value: '' });
  assert(d.querySelector('.upload-state').textContent.includes('25 available')); assert.equal(t.calls.filter(call => call.method === 'uploadAttachment').length, 1);
});

/** Dispatch a drag event with a synthetic DataTransfer. */
function drag(w, type, target, files = [], items = [], types = ['Files']) {
  const event = new w.Event(type, { bubbles: true, cancelable: true }), transfer = { types, files, items, dropEffect: '' };
  Object.defineProperty(event, 'dataTransfer', { value: transfer });
  target.dispatchEvent(event);
  return { event, transfer };
}

test('file drops, drag targets, folders, access, limits and overlays share one upload path', async () => {
  const t = await withServerFiles([]), { w, d, A, D, task } = t, notices = []; A.toast = (text, kind) => notices.push({ text, kind });
  const uploads = () => t.calls.filter(call => call.method === 'uploadAttachment');
  /** The server stores every upload still on its way. */
  const store = async () => { for (const call of uploads().filter(item => !item.settled)) { const name = call.args[1].file.name; call.resolve(serverFile(`${name}-${uploads().indexOf(call)}`, name, 'text')); } await settle(); };
  const zone = () => d.querySelector('.task-attachments'), page = () => d.querySelector('.task-page'), uploadButtons = () => [...zone().querySelectorAll('.attachment-upload')].map(button => [button.textContent, button.closest('.section-heading') !== null]);
  // Upload stands where the first file will, then beside the heading.
  assert.equal(zone().dataset.uploadTask, task.id); assert.deepEqual(uploadButtons(), [['Upload a file', false]]); assert(!zone().querySelector('.attachment-empty'));
  const over = drag(w, 'dragover', d.querySelector('.tp-title'));
  assert(over.event.defaultPrevented); assert.equal(over.transfer.dropEffect, 'copy'); assert(page().classList.contains('is-file-dragover'));
  const a = new w.File(['hello'], 'hello.txt'), b = new w.File(['world'], 'world.md');
  // The whole page takes them, also the activity beside the task.
  const drop = drag(w, 'drop', d.querySelector('.activity-feed'), [a, b]);
  assert(drop.event.defaultPrevented); assert(!page().classList.contains('is-file-dragover'));
  assert.deepEqual(uploads().map(call => [call.args[1].file.name, call.args[1].ephemeral]), [['hello.txt', false], ['world.md', false]]);
  await store(); assert.equal(task.attachments.length, 2);
  assert.deepEqual(uploadButtons(), [['Upload', true]]); assert.equal(zone().querySelector('.section-count').textContent, '2');
  drag(w, 'dragover', zone()); assert(page().classList.contains('is-file-dragover')); assert.equal(drag(w, 'dragover', d.querySelector('.sidebar')).transfer.dropEffect, 'none'); assert(!page().classList.contains('is-file-dragover'));
  // The page says so while the drag is over it, whatever it passes, and no longer once it leaves the window from there.
  const leaves = (from, to) => { const event = new w.MouseEvent('dragleave', { bubbles: true, relatedTarget: to }); Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'] } }); from.dispatchEvent(event); return !page().classList.contains('is-file-dragover'); };
  drag(w, 'dragover', zone()); assert.deepEqual([leaves(zone(), d.querySelector('.tp-title')), leaves(d.querySelector('.tp-title'), null)], [false, true]);
  const count = task.attachments.length; drag(w, 'drop', d.querySelector('.sidebar'), [a]); assert.equal(uploads().length, 2); assert.equal(notices.at(-1).text, 'Drop files on the task');
  assert(!drag(w, 'dragover', zone(), [], [], ['text/plain']).event.defaultPrevented); assert(!drag(w, 'drop', zone(), [], [], ['text/plain']).event.defaultPrevented);
  const folder = { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }), getAsFile: () => new w.File([], 'folder') }, file = { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: false }), getAsFile: () => a };
  drag(w, 'drop', zone(), [a], [folder, file]);
  await waitFor(() => uploads().length === 3, 'only the file inside the drop is sent');
  assert(notices.some(n => n.text.includes('Folders are not supported'))); await store(); assert.equal(task.attachments.length, count + 1);
  drag(w, 'drop', zone(), [new w.File([new Uint8Array(26 * 1024 * 1024)], 'too-large.zip')]);
  await waitFor(() => d.querySelector('.upload-state')?.textContent.includes('exceeds 25 MB'), 'the size limit is reported');
  assert.equal(uploads().length, 3);
  drag(w, 'dragover', zone()); D.users.find(u => u.id === 'taylorwu').admin = false; D.projects[0].members.find(m => m.userId === 'taylorwu').permissions = [];
  drag(w, 'drop', zone(), [a]); assert(!page().classList.contains('is-file-dragover')); assert.equal(uploads().length, 3); assert(notices.at(-1).text.includes('permission'));
  assert.equal(drag(w, 'dragover', zone()).transfer.dropEffect, 'none');
  const protectedOrder = task.attachments.map(f => f.id);
  assert.equal(A.reorderAttachment(task.id, protectedOrder[0], protectedOrder[1], true), false); assert.deepEqual(task.attachments.map(f => f.id), protectedOrder);
  D.users.find(u => u.id === 'taylorwu').admin = true; A.openModal('task'); drag(w, 'drop', zone(), [a]); assert.equal(uploads().length, 3); A.closeOverlays();
  task.attachments = Array.from({ length: 24 }, (_, i) => ({ id: 'existing' + i, name: 'existing.txt', size: 1, state: 'available' })); A.refresh();
  drag(w, 'drop', zone(), [a, b]);
  await waitFor(() => uploads().length === 4, 'the drop fills the last slot');
  assert([...d.querySelectorAll('.upload-state')].some(el => el.textContent.includes('25 available')));
  A.nav('board'); assert(drag(w, 'drop', d.body, [a]).event.defaultPrevented); assert(notices.at(-1).text.includes('Open a task'));
});

test('attachment order is shared by keyboard and pointer moves, which Escape and leaving cancel', async () => {
  const t = await withServerFiles([serverFile('hello', 'hello.txt', 'text'), serverFile('world', 'world.md', 'markdown'), serverFile('third', 'third.txt', 'text')]);
  const { w, d, A, task } = t;
  const order = () => task.attachments.map(f => f.id), moves = () => t.calls.filter(call => call.method === 'reorderAttachment');
  /** The server keeps the order the page sent. */
  const keep = () => answerLast(t, 'reorderAttachment', { items: order().map(id => serverFile(id, task.attachments.find(f => f.id === id).name, 'text')) });
  const zone = () => d.querySelector('.task-attachments');
  const original = order(), grip = () => d.querySelector(`[data-reorder-file="${original[0]}"]`);
  grip().focus(); grip().dispatchEvent(new w.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })); assert.equal(task.attachments.at(-1).id, original[0]); assert.equal(d.activeElement.dataset.reorderFile, original[0]);
  assert.deepEqual(JSON.parse(JSON.stringify(moves()[0].args)), ['bir-079', { attachmentId: 'hello', targetId: 'third', after: true, expectedRevision: 1, idempotencyKey: moves()[0].args[1].idempotencyKey }]); await keep();
  assert.equal(d.activeElement, grip(), 'the moved file keeps focus once the server confirms its place, so the arrow keys go on moving it');
  grip().dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true })); assert.deepEqual(order(), original); await keep();
  const pointer = (type, target, x, y) => { const event = new w.Event(type, { bubbles: true, cancelable: true }); for (const [key, value] of Object.entries({ button: 0, pointerId: 1, clientX: x, clientY: y })) Object.defineProperty(event, key, { value }); target.dispatchEvent(event); };
  const geometry = () => { zone().getBoundingClientRect = () => ({ left: 0, right: 600, top: 0, bottom: 500 }); [...zone().querySelectorAll('[data-attachment-id]')].forEach((row, i) => row.getBoundingClientRect = () => ({ left: 0, right: 600, top: 100 + i * 100, bottom: 190 + i * 100, width: 600, height: 90 })); };
  geometry(); pointer('pointerdown', grip(), 20, 120); pointer('pointermove', d, 20, 370); assert(d.querySelector('.sort-marker')); pointer('pointerup', d, 20, 370);
  assert.equal(task.attachments.at(-1).id, original[0]); assert(!d.querySelector('.sort-marker')); assert(!d.body.classList.contains('list-sorting')); await keep();
  const reordered = order(), sent = moves().length;
  geometry(); pointer('pointerdown', grip(), 20, 320); pointer('pointermove', d, 20, 110); d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); pointer('pointerup', d, 20, 110);
  assert.deepEqual(order(), reordered);
  geometry(); pointer('pointerdown', grip(), 20, 320); pointer('pointermove', d, 700, 110); pointer('pointerup', d, 700, 110); assert.deepEqual(order(), reordered);
  assert.equal(A.reorderAttachment(task.id, original[0], original[0]), false); assert.equal(moves().length, sent);
});

test('an upload counts as unsaved work until it settles', async () => {
  const t = bootApp({ route: 'task/BIR-079', api: { attachments: async () => ({ items: [] }) } });
  assert.equal(t.w.Recovery.hasUnsavedInput(), false);
  t.A.attachFiles('BIR-079', { files: [new t.w.File(['notes'], 'notes.txt', { type: 'text/plain' })], value: '' });
  await waitFor(() => t.calls.some(call => call.method === 'uploadAttachment'), 'the upload was sent');
  assert.equal(t.w.Recovery.hasUnsavedInput(), true, 'leaving now would lose the file');
  t.answer('uploadAttachment', { id: 'f1', name: 'notes.txt', size: 5, mediaType: 'text/plain', previewKind: 'text', isEphemeral: false, uploadedBy: 'taylorwu', uploadedAt: 1, lastAccessedAt: 1, state: 'available', revision: 1 });
  await waitFor(() => !t.w.Recovery.hasUnsavedInput(), 'the settled upload no longer counts');
});

test('an upload, retention change and delete still finish after a live update replaced the task', async () => {
  const file = (overrides = {}) => ({ id: 'f1', name: 'notes.txt', size: 5, mediaType: 'text/plain', previewKind: 'text', isEphemeral: false, uploadedBy: 'taylorwu', uploadedAt: 1, lastAccessedAt: 1, state: 'available', revision: 1, contentUrl: '/content', downloadUrl: '/download', ...overrides });
  const t = bootApp({ route: 'task/BIR-079', prepare: D => { D.tasks.find(item => item.id === 'BIR-079').internalId = 'bir-079'; }, api: { attachments: async () => ({ items: [] }) } });
  const replace = () => { const current = t.D.tasks.find(item => item.id === 'BIR-079'), copy = { ...current, attachments: [...(current.attachments || [])].map(item => ({ ...item })) }; t.D.tasks.splice(t.D.tasks.indexOf(current), 1, copy); return copy; };
  const answer = async (method, value) => { await waitFor(() => t.calls.some(call => call.method === method && !call.settled), `${method} was sent`); replace(); t.answer(method, value); };
  const notices = []; const toast = t.A.toast; t.A.toast = (text, kind) => { notices.push(text); return toast(text, kind); };
  t.A.attachFiles('BIR-079', { files: [new t.w.File(['notes'], 'notes.txt', { type: 'text/plain' })], value: '' });
  await answer('uploadAttachment', file());
  await waitFor(() => notices.includes('Attachment added'), 'the upload completes');
  assert.equal(t.D.tasks.find(item => item.id === 'BIR-079').attachments.filter(item => item.id === 'f1').length, 1);
  assert.equal(t.d.querySelector('.upload-row'), null, 'no failed upload row offers Retry');
  t.A.setAttachmentTemporary('BIR-079', 'f1', true);
  await answer('updateAttachment', file({ isEphemeral: true, revision: 2 }));
  await waitFor(() => notices.includes('Attachment marked temporary'), 'the retention change completes');
  assert.equal(t.D.tasks.find(item => item.id === 'BIR-079').attachments[0].ephemeral, true);
  t.A.delAttachment('BIR-079', 0); t.d.querySelector('[data-confirm-accept]').click();
  await answer('deleteAttachment', {});
  await waitFor(() => notices.includes('Attachment deleted'), 'the delete completes');
  assert.deepEqual(t.D.tasks.find(item => item.id === 'BIR-079').attachments, []);
});

test('a read of the files that began before a change made here never shows, and the next read keeps its kind', async () => {
  // Each read waits until the test answers it with the list the server had.
  const reads = [];
  const t = bootApp({ route: 'task/BIR-079', prepare: D => { D.tasks.find(item => item.id === 'BIR-079').internalId = 'bir-079'; }, api: {
    attachments: (_id, options = {}) => new Promise(resolve => reads.push({ answer: items => { reads.answered += 1; resolve({ items }); }, background: !!options.background })),
    // A live update reads the comments and history too.
    comments: async () => ({ items: [], nextCursor: null }), taskActivity: async () => ({ visits: [] }),
  } });
  reads.answered = 0;
  const file = (id, overrides = {}) => serverFile(id, `${id}.txt`, 'text', overrides);
  const task = () => t.D.tasks.find(item => item.id === 'BIR-079');
  const order = () => Array.from(task().attachments, item => item.id);
  const temporary = id => task().attachments.find(item => item.id === id).ephemeral;
  /** The next read, once it is sent. */
  const held = async () => { const count = reads.answered + 1; await waitFor(() => reads.length >= count, 'a read was sent'); return reads[count - 1]; };
  /** Answer `read` with the list the server had, and let it land. */
  const answer = async (read, items) => { read.answer(items); await settle(); };
  /** Answer every read still out, and those it leads to, with the server's list now. */
  const drain = async items => { await settle(); while (reads.length > reads.answered) await answer(reads[reads.answered], items); };
  const confirm = async (method, value) => { await waitFor(() => t.calls.some(call => call.method === method && !call.settled), `${method} was sent`); await answerLast(t, method, value); };

  // The page's first read is out when an upload finishes. It is read again,
  // and that read is not in the background either.
  const first = await held();
  t.A.attachFiles('BIR-079', { files: [new t.w.File(['a'], 'a.txt', { type: 'text/plain' })], value: '' });
  await confirm('uploadAttachment', file('a'));
  await answer(first, []);
  assert.deepEqual(order(), ['a'], 'the uploaded file stays');
  assert.equal((await held()).background, false);
  await drain([file('a'), file('b'), file('c')]);
  assert.deepEqual(order(), ['a', 'b', 'c']);

  // A live update's read is out while a file is deleted.
  filesChanged(t); let read = await held();
  t.A.delAttachment('BIR-079', 2); t.d.querySelector('[data-confirm-accept]').click();
  await confirm('deleteAttachment', {});
  await answer(read, [file('a'), file('b'), file('c')]);
  assert.deepEqual(order(), ['a', 'b'], 'the deleted file stays gone');
  await drain([file('a'), file('b')]);
  assert.deepEqual(order(), ['a', 'b']);

  // Out while a file moves: the new order shows at once, and stays before
  // the server answers, also against a read that began after the move.
  filesChanged(t); read = await held();
  t.A.reorderAttachment('BIR-079', 'b', 'a');
  assert.deepEqual(order(), ['b', 'a']);
  await answer(read, [file('a'), file('b')]);
  assert.deepEqual(order(), ['b', 'a'], 'the order doesn\'t jump back');
  filesChanged(t); read = await held();
  await answer(read, [file('a'), file('b')]);
  assert.deepEqual(order(), ['b', 'a'], 'nor for a read that began while the move waited');
  assert.equal(reads.length, reads.answered, 'nothing is read again while the move waits');
  await confirm('reorderAttachment', { items: [file('b'), file('a')] });
  await drain([file('b'), file('a')]);
  assert.deepEqual(order(), ['b', 'a']);

  // Out while a file becomes temporary: the switch shows it at once, and
  // keeps it before the server answers.
  filesChanged(t); read = await held();
  t.A.setAttachmentTemporary('BIR-079', 'a', true);
  await answer(read, [file('b'), file('a')]);
  assert.equal(temporary('a'), true, 'the switch doesn\'t jump back');
  filesChanged(t); read = await held();
  await answer(read, [file('b'), file('a')]);
  assert.equal(temporary('a'), true, 'nor for a read that began while the change waited');
  await confirm('updateAttachment', file('a', { isEphemeral: true, revision: 2 }));
  await drain([file('b'), file('a', { isEphemeral: true, revision: 2 })]);
  assert.equal(temporary('a'), true);

  // A change that fails also ends the wait: the files are read again.
  t.A.setAttachmentTemporary('BIR-079', 'a', false);
  filesChanged(t); read = await held();
  await answer(read, [file('b'), file('a', { isEphemeral: true, revision: 2 })]);
  assert.equal(temporary('a'), false);
  await waitFor(() => t.calls.some(call => call.method === 'updateAttachment' && !call.settled), 'the change was sent');
  t.calls.find(call => call.method === 'updateAttachment' && !call.settled).reject(new ApiError('The server failed', { status: 500, code: 'internal' }));
  await settle();
  assert.equal(temporary('a'), true, 'the switch goes back');
  await held();
  await drain([file('b'), file('a', { isEphemeral: true, revision: 2 })]);
  assert.equal(temporary('a'), true);

  // A move that meets a conflict is read again once, as it settles.
  const before = reads.length;
  t.A.reorderAttachment('BIR-079', 'a', 'b');
  await waitFor(() => t.calls.some(call => call.method === 'reorderAttachment' && !call.settled), 'the move was sent');
  t.calls.find(call => call.method === 'reorderAttachment' && !call.settled).reject(new ApiError('Changed elsewhere', { status: 409, code: 'revision_conflict' }));
  await settle();
  assert.deepEqual(order(), ['b', 'a'], 'the move goes back');
  await drain([file('b'), file('a', { isEphemeral: true, revision: 2 })]);
  assert.equal(reads.length, before + 1, 'one read follows the conflict');
  assert.deepEqual(reads.slice(0, 2).map(item => item.background), [false, false]);
  assert(reads.slice(2).every(item => item.background), 'reads after a live update stay in the background');
});

test('live updates read attachments and storage usage again passively', async () => {
  const reads = [];
  const t = bootApp({ route: 'task/BIR-079', prepare: D => { D.tasks.find(item => item.id === 'BIR-079').internalId = 'bir-079'; }, api: {
    attachments: async (_id, options = {}) => { reads.push(['attachments', !!options.background]); return { items: [] }; },
    storageUsage: async (options = {}) => { reads.push(['storage', !!options.background]); return { budgetBytes: 100, highWatermarkBytes: 90, lowWatermarkBytes: 80, usedBytes: 1, permanentBytes: 1, temporaryBytes: 0, cleanedRecords: 0, reservedBytes: 0, projects: [], recentCleanup: [] }; },
  } });
  const listener = change => t.runtime.publish(change);
  // Each read answers at once; let its reply land before the next step.
  const answered = async (count, message) => { await waitFor(() => reads.length === count, message); await settle(); };
  await answered(1, 'the task page reads its attachments');
  filesChanged(t);
  await answered(2, 'a live update reads them again');
  const current = t.D.tasks.find(item => item.id === 'BIR-079');
  t.D.tasks.splice(t.D.tasks.indexOf(current), 1, { ...current, attachments: [] }); t.A.refresh();
  await answered(3, 'a replaced task reads them again');
  t.A.nav('storage');
  await answered(4, 'Storage reads usage');
  listener({ type: 'sse', kind: 'activity.changed' });
  await answered(5, 'a live update reads usage again');
  listener({ type: 'bootstrap' }); t.A.refresh();
  await answered(6, 'a refresh reads usage again');
  assert.deepEqual(reads, [['attachments', false], ['attachments', true], ['attachments', true], ['storage', false], ['storage', true], ['storage', true]]);
});

test('a task page reads its attachments once each time it opens, and keeps them when a live read replaces the task', async () => {
  let reads = 0, taskReads;
  // The task as the server sends it. Reading it replaces the task's object, as the projection does.
  const view = (revision, title) => ({ id: 'bir-079', taskKey: 'BIR-079', projectId: 'p1', trackId: 't1', epicId: 'e2', title, description: '', status: 'planning', position: 1, createdAt: 1, updatedAt: revision, assigneeIds: [], activeBlock: null, revision });
  let latest = view(1, 'Flexible reading schedule');
  const t = bootApp({ route: 'board', api: {
    attachments: async () => { reads++; return { items: [serverFile('notes', 'notes.txt', 'text')] }; },
    task: async () => latest,
  }, reads: { task: id => taskReads.task(id) } });
  // The route loader's task read draws the page again, as boot.js wires it.
  taskReads = createReadController({ api: t.api, data: t.D, onTask: task => { const context = t.A.context(); if (context.view === 'task' && context.taskId === task.id) t.A.refresh(); } });
  const open = async () => { t.A.openTask('BIR-079'); await settle(); await t.bridge.loadCurrentRoute(); await settle(); };
  await open();
  assert.equal(reads, 1, 'the task opens');
  // Another person changes the task: its live read replaces the task, which keeps its files.
  latest = view(2, 'Changed elsewhere');
  t.events.at(-1).emit('hint', { kind: 'activity.changed', projectId: 'p1', taskId: 'bir-079', entityType: 'task', entityId: 'bir-079', entityRevision: 2 });
  await waitFor(() => t.d.querySelector('.tp-title').value === 'Changed elsewhere', 'the live read draws the changed task'); await settle();
  assert.equal(reads, 1, 'a change to the task reads no files');
  assert.equal(t.d.querySelector('.attachment-title').textContent, 'notes.txt');
  t.A.nav('board'); await open();
  assert.equal(reads, 2, 'the task opens again');
  assert.equal(t.d.querySelector('.attachment-title').textContent, 'notes.txt');
});

test('a live reload of the files waits for a press on the page to end, so its click lands', async () => {
  let reads = 0;
  const files = [serverFile('notes', 'notes.txt', 'text')];
  const t = await withServerFiles(files, {}, { api: { attachments: async () => { reads++; return { items: files }; } } });
  const card = () => t.d.querySelector('[data-attachment-id="notes"]'), pressed = card();
  const pointer = type => pressed.dispatchEvent(new t.w.PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }));
  pointer('pointerdown');
  filesChanged(t);
  await waitFor(() => reads === 2, 'the live change reads the files'); await settle();
  assert.equal(card(), pressed, 'the file stays under the pressed button');
  pointer('pointerup'); pressed.dispatchEvent(new t.w.MouseEvent('click', { bubbles: true, cancelable: true }));
  await waitFor(() => card() !== pressed, 'the files are drawn again once the press ends');
});

/** A task page whose server lists `files` until `change` gives it another list and a live hint of that. */
async function withLiveFiles(files, contents, options = {}) {
  // A live read reads the page's activity too, so it answers before the next change reads again.
  const t = await withServerFiles(files, contents, { ...options, api: { attachments: async () => ({ items: files }), comments: async () => ({ items: [], nextCursor: null }), taskActivity: async () => ({ visits: [] }) } });
  const ids = list => list.map(file => file.id + file.state).join();
  return {
    ...t,
    change: async list => { files = list; filesChanged(t); await waitFor(() => ids(t.task.attachments) === ids(list), 'the files are read again'); },
    view: () => t.d.querySelector('.file-overlay:not([data-motion-exiting])'),
    said: () => [...t.d.querySelectorAll('.toast')].map(toast => toast.textContent).join(),
  };
}
const report = (id, uploadedAt, overrides = {}) => serverFile(id, 'report.txt', 'text', { uploadedAt, ...overrides });

test('a file that a newer one with its name replaces stays open and offers that one, and one that is gone closes and says so', async () => {
  const { d, A, change, view, said } = await withLiveFiles([report('v1', 5), serverFile('notes', 'notes.txt', 'text')], { '/source/v1': 'One', '/source/v3': 'Three' });
  const text = () => view().querySelector('pre')?.textContent, offer = () => d.querySelector('[data-file-new-version]');
  const opener = d.querySelector('.attachment-title'); opener.focus();
  A.previewAttachment('BIR-079', 'v1'); await waitFor(() => text() === 'One', 'the file shows');
  const details = d.querySelector('[data-file-details]'); details.focus(); details.click();
  await change([report('v0', 4), report('v1', 5)]); assert.equal(offer(), null, 'the file is still there');
  // Two uploads can come in one second.
  await change([report('v0', 4), report('v2', 5)]);
  assert.equal(text(), 'One', 'nobody loses their place'); assert.equal(d.querySelector('[data-file-meta]').textContent, 'Old version · BIR-079'); assert.equal(d.querySelector('[data-file-status]').textContent, 'Old version');
  assert.equal(offer().textContent, 'Show new version'); assert.equal(d.activeElement, offer(), 'focus moves on from the control that went');
  assert.deepEqual(['[data-file-details]', '[data-file-download]', '.file-navigation', '.file-toolbar', '.has-details'].map(selector => view().querySelector(selector)), [null, null, null, null, null], 'what needs the old file goes');
  await change([report('v1', 5), report('v2', 5)]); assert.equal(offer(), null, 'an Undo brings the file back'); assert.equal(text(), 'One'); assert(d.querySelector('[data-file-details]'));
  // A version later, the same button leads to the newest.
  await change([report('v2', 6)]); await change([report('v3', 7), report('v2', 6)]); offer().click();
  await waitFor(() => text() === 'Three', 'the newest file shows'); assert.equal(offer(), null); assert(d.querySelector('[data-file-details]') && d.querySelector('[data-file-download]'));
  assert(!opener.isConnected); d.querySelector('[data-file-close]').click();
  assert.equal(d.activeElement.className, 'attachment-title', 'focus goes back to the file by its name, as its ID is another'); assert.equal(d.activeElement.textContent, 'report.txt');

  A.previewAttachment('BIR-079', 'v3');
  await change([report('v2', 6)]); assert.equal(view(), null, 'an older file with the name is no new version'); assert.match(said(), /This attachment is no longer available/);
  await change([report('v3', 7)]); A.previewAttachment('BIR-079', 'v3'); assert(view());
  await change([report('v3', 7, { state: 'cleaned' })]); await waitFor(() => !view(), 'a cleaned up file closes'); assert.match(said(), /This temporary file was cleaned up/);
});

test('an old version keeps the tools that it is read with', async () => {
  const page = (id, uploadedAt) => serverFile(id, 'plan.html', 'html', { uploadedAt, htmlPreviewUrl: `/api/attachments/${id}/preview/html` }), picture = (id, uploadedAt) => serverFile(id, 'chart.png', 'image', { uploadedAt });
  const { d, A, change } = await withLiveFiles([page('v1', 1), picture('p1', 1)]), $ = selector => d.querySelector(`.file-dialog ${selector}`);
  A.previewAttachment('BIR-079', 'v1'); await change([page('v2', 2), picture('p1', 1)]);
  assert.equal($('.file-toolbar'), null, 'a page needs none');
  $('[data-file-new-version]').click(); $('[data-view-source]').click(); $('[data-view-preview]').focus(); await change([page('v3', 3), picture('p1', 1)]);
  assert.equal(d.activeElement, $('header .file-toolbar [data-view-preview]'), 'its source has a way back, which keeps the focus'); assert.equal($('[data-html-restart]'), null, 'the server has no copy left');
  $('[data-view-preview]').click(); assert(!$('.document-preview').hidden);
  A.previewAttachment('BIR-079', 'p1'); await change([page('v3', 3), picture('p2', 2)]);
  assert($('header .file-toolbar .image-controls')); assert.equal($('.file-navigation'), null);
});

test('Previous and Next say which file shows, keep the focus and follow the task\'s files', async () => {
  const file = name => serverFile(name, `${name}.txt`, 'text'), { d, A, change } = await withLiveFiles(['a', 'b', 'c'].map(file));
  const $ = selector => d.querySelector(`.file-dialog ${selector}`), focused = () => d.activeElement.getAttribute('aria-label');
  A.previewAttachment('BIR-079', 'a'); assert.equal($('[data-file-status]').textContent, '');
  $('[data-file-next]').click(); assert.equal($('[data-file-status]').textContent, 'b.txt, file 2 of 3'); assert.equal(focused(), 'Next file');
  $('[data-file-next]').click(); assert.equal($('[data-file-status]').textContent, 'c.txt, file 3 of 3'); assert.equal(focused(), 'Previous file', 'the last file has no next one');
  await change(['a', 'b', 'c', 'd'].map(file)); assert.equal($('[data-file-position]').textContent, 'File 3 of 4'); assert(!$('[data-file-next]').disabled); $('[data-file-next]').focus();
  await change(['b', 'c'].map(file)); assert.equal($('[data-file-position]').textContent, 'File 2 of 2'); assert.equal(focused(), 'Previous file');
  await change(['c'].map(file)); assert($('.file-navigation').hidden); assert.equal(focused(), 'Close file preview');
});

/** The ID of the file that shows, what the page's address calls it, and the tab's title. */
const named = t => [t.view()?.querySelector('[data-file-download]').getAttribute('href').slice('/download/'.length) ?? null, decodeURIComponent(/^#\/task\/BIR-079(?:\?file=(.*))?$/.exec(t.w.location.hash)?.[1] ?? ''), t.d.title];
const TASK = 'BIR-079 · Flexible reading schedule · oneloop', titled = name => `${name} · BIR-079 · oneloop`;

test('the address of a file opens it over its task, by its name or its ID, and the newest file has the name', async () => {
  const odd = 'Q4 план & «draft» #1?.md';
  for (const [asked, files, ...result] of [
    ['report.txt', [report('v1', 5)], 'v1', 'report.txt'],
    ['v1', [report('v1', 5)], 'v1', 'report.txt'],
    ['report.txt', [report('v1', 5), report('v2', 6)], 'v2', 'report.txt'],
    ['v1', [report('v1', 5), report('v2', 6)], 'v1', 'v1'],
    ['report.txt', [report('v1', 5), report('v2', 6, { state: 'cleaned' })], 'v1', 'report.txt'],
    [odd, [serverFile('odd', odd, 'markdown')], 'odd', odd],
  ]) {
    const t = await withLiveFiles(files, {}, { route: `task/bir-079?file=${encodeURIComponent(asked)}` });
    assert.deepEqual(named(t), [...result, titled(files.find(({ id }) => id === result[0]).name)]);
    assert.equal(t.view().querySelector('[data-file-tab]').getAttribute('href'), t.w.location.hash); assert.equal(t.w.history.length, 1);
    // The page is drawn again under the file, which nothing on it opened.
    t.A.refresh(); t.view().querySelector('[data-file-close]').click();
    assert.deepEqual(named(t), [null, '', TASK]); assert.equal(t.d.activeElement, t.d.querySelector('.topbar h1'));
  }
});

test('the address of a file that only downloads offers the download, and one of a file that is gone opens the task and says so', async () => {
  const archive = await withLiveFiles([serverFile('zip', 'data.zip', null), report('v1', 5), serverFile('notes', 'notes.txt', 'text')], {}, { route: 'task/BIR-079?file=data.zip' });
  assert.deepEqual(named(archive).slice(0, 2), ['zip', 'data.zip']); assert.equal(archive.view().querySelector('.file-preview-content').textContent, 'Preview is not available for this format. Download the original file.');
  assert(archive.view().querySelector('.file-navigation').hidden, 'it is none of the files that Previous and Next show');

  for (const [files, text] of [[[], 'This attachment is no longer available'], [[report('v1', 5, { state: 'cleaned' })], 'This temporary file was cleaned up']]) {
    const t = await withLiveFiles(files, {}, { route: 'task/BIR-079?file=report.txt' });
    await waitFor(() => t.said() === text, 'it says why'); assert.deepEqual(named(t), [null, '', TASK]);
  }
});

test('the address and the title follow the file that shows, in the same history entry, until its reader closes it or goes to another page', async () => {
  const t = await withLiveFiles([report('v1', 5), serverFile('notes', 'notes.txt', 'text')]), { w, d, A } = t, press = key => d.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true }));
  const $ = selector => t.view().querySelector(selector);
  assert.deepEqual(named(t), [null, '', TASK]);
  A.previewAttachment('BIR-079', 'v1'); assert.deepEqual(named(t), ['v1', 'report.txt', titled('report.txt')]);
  $('[data-file-next]').click(); assert.deepEqual(named(t), ['notes', 'notes.txt', titled('notes.txt')]);
  press('Escape'); assert.deepEqual(named(t), [null, '', TASK]);
  // Another file takes the name of the one that shows, and gives it back.
  A.previewAttachment('BIR-079', 'v1'); await t.change([report('v1', 5), report('v2', 6)]);
  assert.deepEqual(named(t).slice(0, 2), ['v1', 'v1']); assert.equal($('[data-file-tab]').getAttribute('href'), '#/task/BIR-079?file=v1');
  await t.change([report('v1', 5)]); assert.deepEqual(named(t).slice(0, 2), ['v1', 'report.txt']);
  // The name goes with a new version, which the address leads to.
  await t.change([report('v2', 6)]); assert.equal(w.location.hash, '#/task/BIR-079?file=report.txt'); $('[data-file-new-version]').click();
  assert.deepEqual(named(t).slice(0, 2), ['v2', 'report.txt']);
  // One that its ID names, as an older file with the name, leads to it too.
  await t.change([report('v2', 6), report('v3', 7)]); assert.equal(w.location.hash, '#/task/BIR-079?file=v2');
  await t.change([report('v3', 7)]); assert.equal(w.location.hash, '#/task/BIR-079?file=report.txt');
  await t.change([]); assert.deepEqual(named(t), [null, '', TASK]);
  assert.equal(w.history.length, 1);
  await t.change([report('v2', 6)]); A.previewAttachment('BIR-079', 'v2'); A.nav('board');
  assert.equal(t.view(), null); assert.equal(w.location.hash, '#/board/BIR'); assert.equal(d.title, 'Board · Birch Grove · oneloop');
});

test('a link to a file of the open task shows it in place, also a new one, and one without a file closes it', async () => {
  let files = ['a', 'b'].map(name => serverFile(name, `${name}.txt`, 'text')), reads = 0;
  const t = await withServerFiles(files, {}, { api: { attachments: async () => { reads++; return { items: files }; }, comments: async () => ({ items: [], nextCursor: null }), taskActivity: async () => ({ visits: [] }) } });
  const { d, bridge } = t, live = { ...t, view: () => d.querySelector('.file-overlay:not([data-motion-exiting])') }, go = file => bridge.followLink(`#/task/BIR-079${file ? `?file=${file}` : ''}`);
  const draft = d.getElementById('cmtIn'); draft.value = 'Half a thought';
  for (const name of ['a', 'b']) { await go(`${name}.txt`); assert.deepEqual(named(live).slice(0, 2), [name, `${name}.txt`]); }
  const content = d.querySelector('.file-preview-content'); await go('b.txt'); assert.equal(d.querySelector('.file-preview-content'), content, 'the file that shows stays as it is');
  await go(); assert.deepEqual(named(live), [null, '', TASK]);
  assert.equal(reads, 1); files = [...files, serverFile('c', 'c.txt', 'text')];
  const link = d.createElement('a'); link.href = '#/task/BIR-079?file=c.txt'; d.querySelector('.task-page').append(link); link.focus(); link.click();
  await waitFor(() => live.view(), 'the page reads its files again'); assert.deepEqual(named(live).slice(0, 2), ['c', 'c.txt']);
  await go('gone.txt'); await waitFor(() => !t.w.location.hash.includes('file='), 'nothing has that name'); assert.equal(live.view(), null); assert.match(d.querySelector('.toast').textContent, /This attachment is no longer available/);
  assert.equal(d.getElementById('cmtIn'), draft); assert.equal(draft.value, 'Half a thought');
});

test('a file that comes late leaves someone at what they went on to meanwhile, which a click on an empty place is not', async () => {
  for (const [goOn, opens = false] of [
    [t => t.A.openSearch()], [t => t.A.confirm({ title: 'Delete BIR-079?', text: '', action: 'Delete', confirm() {} })],
    [t => t.d.getElementById('cmtIn').focus()], [t => t.d.querySelector('.task-actions-button').click()], [t => t.d.getElementById('main').focus(), true],
  ]) {
    const list = deferred(), t = bootApp({ route: 'task/BIR-079?file=report.txt', actions: true, api: { attachments: () => list.promise } });
    goOn(t); const at = t.d.activeElement; assert(!at.matches('body,h1'));
    list.resolve({ items: [report('v1', 5)] }); await waitFor(() => t.d.querySelector('.attachment-title'), 'the files are listed');
    assert.equal(!!t.d.querySelector('.file-overlay'), opens); assert.equal(t.w.location.hash, `#/task/BIR-079${opens ? '?file=report.txt' : ''}`);
    if (!opens) assert.equal(t.d.activeElement, at);
  }
});

test('an address opens its file whatever had the focus before: a control that stays, the phone sidebar, a panel or a form', async () => {
  for (const [route, before] of [
    ['board', t => t.d.querySelector('.nav-item[title="Board"]').focus()],
    ['board', t => { t.w.innerWidth = 390; t.A.toggleSidebar(true); }],
    ['roadmap/BIR', t => t.A.openPeek('e9')],
    ['board', t => t.A.openModal('task')],
  ]) {
    const t = bootApp({ route, api: { attachments: async () => ({ items: [report('v1', 5)] }) } }), view = () => t.d.querySelector('.file-overlay');
    before(t); assert(!t.d.activeElement.matches('body,h1'), route); t.w.location.hash = '#/task/BIR-079?file=report.txt';
    await waitFor(view, `${route}: the file opens`);
    t.d.querySelector('[data-file-close]').click(); assert.equal(t.d.activeElement, t.d.querySelector('.topbar h1'), route);
  }
});

test('an address of the task under a form or a question closes that and shows its file on the page that is there', async () => {
  let reads = 0;
  const files = [report('v1', 5), serverFile('notes', 'notes.txt', 'text')], t = await withServerFiles(files, {}, { api: { attachments: async () => { reads++; return { items: files }; } } });
  const { d, w, A } = t, loads = [], draft = d.getElementById('cmtIn'); w.addEventListener('hashchange', () => loads.push(w.location.hash));
  for (const [name, open] of [['notes.txt', () => A.openModal('block', 'BIR-079')], ['report.txt', () => A.delAttachment('BIR-079', 0)]]) {
    open(); assert(d.querySelector('.modal,.confirm-dialog')); w.location.hash = `#/task/BIR-079?file=${name}`;
    await waitFor(() => d.querySelector('.file-overlay:not([data-motion-exiting]) h2')?.textContent === name, `${name} opens`);
    assert.equal(d.querySelector('.modal,.confirm-dialog'), null); d.querySelector('[data-file-close]').click();
  }
  assert.equal(d.getElementById('cmtIn'), draft); assert.deepEqual([reads, loads], [1, []], 'nothing loads again');
});

test('a file opens in place of a list on the page, whose control gets the focus back', async () => {
  const { d, A } = await withLiveFiles([report('v1', 5)], {}, { actions: true }), control = d.querySelector('.task-page .sel-btn');
  control.focus(); control.click(); assert(d.querySelector('.pop'));
  A.previewAttachment('BIR-079', 'v1'); assert.equal(d.querySelector('.pop'), null);
  d.querySelector('[data-file-close]').click(); assert.equal(d.activeElement, control);
});

test('Escape answers a question over a file, which stays', async () => {
  const t = await withLiveFiles([report('v1', 5)]), { d, w, A } = t, box = d.getElementById('cmtIn');
  box.value = 'Half a thought'; box.dispatchEvent(new w.Event('input', { bubbles: true })); A.previewAttachment('BIR-079', 'v1');
  w.location.hash = '#/board/BIR'; await waitFor(() => d.querySelector('.confirm-dialog'), 'oneloop asks');
  d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(d.querySelector('.confirm-dialog'), null); assert(t.view()); assert.equal(w.location.hash, '#/task/BIR-079?file=report.txt');
});

test('a file that is deleted elsewhere takes the question over it along, and the page stays', async () => {
  const t = await withLiveFiles([report('v1', 5)]), { d, w, A } = t, box = d.getElementById('cmtIn');
  box.value = 'Half a thought'; box.dispatchEvent(new w.Event('input', { bubbles: true })); A.previewAttachment('BIR-079', 'v1');
  w.location.hash = '#/board/BIR'; await waitFor(() => d.querySelector('.confirm-dialog'), 'oneloop asks');
  await t.change([]);
  assert.equal(d.querySelector('.confirm-dialog'), null); assert.deepEqual(named(t), [null, '', TASK]); assert.match(t.said(), /This attachment is no longer available/);
  assert(!d.getElementById('app').inert); assert.equal(d.activeElement, d.querySelector('.topbar h1')); assert.equal(box.value, 'Half a thought');
});

test('a file goes with its task once the server says that the task is gone or closed to this person', async () => {
  for (const status of [404, 403]) {
    const t = await withLiveFiles([report('v1', 5)]); t.A.previewAttachment('BIR-079', 'v1'); assert(t.view());
    t.w.Recovery.handleRouteError(new ApiError('no answer', { status }));
    assert.equal(t.view(), null, String(status)); assert(t.d.querySelector('.page-error'));
  }
});

test('a file that shows while it is deleted here closes, and its name goes from the address, without a word beside Undo', async () => {
  let files = [report('v1', 5)], reads = 0; const deleted = deferred(), notices = [];
  const t = await withServerFiles(files, {}, { api: { attachments: async () => { reads++; return { items: files }; }, deleteAttachment: () => deleted.promise, comments: async () => ({ items: [], nextCursor: null }), taskActivity: async () => ({ visits: [] }) } });
  const view = () => t.d.querySelector('.file-overlay:not([data-motion-exiting])'); t.A.toast = text => notices.push(text);
  t.A.delAttachment('BIR-079', 0); t.d.querySelector('[data-confirm-accept]').click(); t.A.previewAttachment('BIR-079', 'v1'); assert(view());
  files = []; deleted.resolve({}); await waitFor(() => !view(), 'the file closes'); assert.deepEqual(named({ ...t, view }), [null, '', TASK]);
  filesChanged(t); await waitFor(() => reads === 2, 'the live change of the deletion reads the files'); await settle(); assert.deepEqual(notices, ['Attachment deleted']);
});

test('a file that was open when the session ended opens again after the sign-in', async () => {
  const t = await withLiveFiles([report('v1', 5)], {}, { route: 'task/BIR-079?file=report.txt' }), { session } = t.D;
  t.D.session = null; t.runtime.publish({ type: 'auth', session: null }); t.A.refresh();
  assert.equal(t.view(), null); assert.equal(t.w.location.hash, '#/task/BIR-079?file=report.txt'); assert.equal(t.d.title, 'oneloop');
  t.D.session = { ...session, id: 'next' }; t.runtime.publish({ type: 'auth', session: t.D.session }); t.A.resolveRoute(); t.A.refresh();
  await waitFor(() => t.view(), 'the file opens'); assert.deepEqual(named(t), ['v1', 'report.txt', titled('report.txt')]);
});

test('Open in new tab leaves this tab as it is', async () => {
  const t = await withLiveFiles([report('v1', 5)], {}, { route: 'task/BIR-079?file=report.txt', actions: true }), click = new t.w.MouseEvent('click', { bubbles: true, cancelable: true });
  t.view().querySelector('[data-file-tab]').dispatchEvent(click);
  assert(!click.defaultPrevented, 'the browser follows it'); assert.equal(named(t)[0], 'v1');
});

/** What the page's queries answer in a window `width` pixels wide, with a mouse or on a `touch` screen. */
const windowOf = (width, touch = false) => query => query.split(',').some(part => width <= Number(/max-width:\s*(\d+)px/.exec(part)?.[1]) && (touch || !part.includes('coarse')));

test('the way to other files and to a new tab stays at one place in the bar, and a phone finds room for it by what else shows', async () => {
  const files = [serverFile('notes', 'notes.md', 'markdown'), serverFile('receipt', 'receipt.pdf', 'pdf'), serverFile('photo', 'photo.png', 'image')];
  const bar = 'header > .file-navigation + [data-file-tab] + [data-file-details]', panel = '.file-info-tools';
  for (const [width, ...places] of [
    [1280, bar, bar, bar], [768, bar, bar, bar],
    [390, `${panel} > .file-toolbar + .file-navigation + [data-file-tab]`, `${panel} > .file-navigation + [data-file-tab]`, `:has(${panel} > [data-file-tab]:only-child) header > .file-toolbar > .file-navigation + .file-tools`],
  ]) {
    const { d, A } = await withServerFiles(files, {}, { media: windowOf(width) });
    A.previewAttachment('BIR-079', 'notes');
    for (const [index, place] of places.entries()) {
      assert(d.querySelector(`.file-dialog${place.startsWith(':') ? '' : ' '}${place}`), `${files[index].name} at ${width}px`); d.querySelector('[data-file-next]').click();
    }
    assert(d.querySelector('header .file-toolbar .image-controls'), 'a picture is read with its tools');
  }
});

test('a tool keeps the focus as it moves with the width of the window', async () => {
  let width = 1280; const queries = [];
  const { d, A } = await withServerFiles([serverFile('notes', 'notes.md', 'markdown'), serverFile('data', 'data.txt', 'text')], { '/source/notes': '# Notes' }, {
    setup: w => {
      w.fetch = async () => ({ ok: true, arrayBuffer: async () => new TextEncoder().encode('# Notes').buffer });
      w.matchMedia = query => { const list = { get matches() { return windowOf(width)(query); }, addEventListener: (_, run) => queries.push(run), removeEventListener() {} }; return list; };
    },
  });
  const resize = to => { width = to; for (const run of queries) run(); }, $ = selector => d.querySelector(`.file-dialog ${selector}`);
  A.previewAttachment('BIR-079', 'notes'); await waitFor(() => $('[data-view-source]'), 'the file shows');
  $('[data-view-source]').focus(); resize(768); assert.equal(d.activeElement, $('[data-file-details]'), 'the closed details hold it now');
  $('[data-file-details]').click(); $('[data-view-source]').focus(); resize(1280); assert.equal(d.activeElement, $('header [data-view-source]'));
  $('[data-file-next]').focus(); resize(390); assert.equal(d.activeElement, $('.file-info [data-file-next]'));
});

test('on a phone, the details cover the file and hold the tools that it can be read without', async () => {
  const t = await withServerFiles([serverFile('notes', 'notes.md', 'text'), serverFile('data', 'data.txt', 'text')], { '/source/notes': '# Notes', '/source/data': 'data' }, { media: windowOf(390) });
  const { d, A } = t, $ = selector => d.querySelector(selector);
  A.previewAttachment('BIR-079', 'notes'); await waitFor(() => $('[data-view-source]'), 'the file shows');
  assert($('.file-info[hidden] .file-toolbar [data-view-source]'), 'the bar has one row');
  $('[data-file-details]').click(); assert($('.file-preview-content').inert, 'the details cover the file');
  $('[data-view-source]').focus(); $('[data-view-source]').click(); assert($('.file-info').hidden && !$('.file-preview-content').inert, 'a used tool shows the file'); assert(!$('.html-source').hidden); assert.equal(d.activeElement, $('[data-file-details]'), 'and gives its focus to the way back to it');
  $('[data-file-details]').click(); $('[data-file-next]').click();
  assert.equal($('#file-preview-title').textContent, 'data.txt'); assert($('.file-info').hidden, 'the next file shows');
});

test('on a tablet, the details hold the same tools next to the file', async () => {
  const t = await withServerFiles([serverFile('notes', 'notes.md', 'text'), serverFile('data', 'data.txt', 'text')], { '/source/notes': '# Notes', '/source/data': 'data' }, { media: windowOf(768) });
  const { d, A } = t, $ = selector => d.querySelector(selector);
  A.previewAttachment('BIR-079', 'notes'); await waitFor(() => $('.file-info[hidden] .file-toolbar [data-view-source]'), 'the bar leaves its room to the name');
  $('[data-file-details]').click(); assert(!$('.file-preview-content').inert, 'the file stays in reach');
  $('[data-view-source]').click(); assert(!$('.file-info').hidden && !$('.html-source').hidden, 'a used tool leaves the details open');
  $('[data-file-next]').click(); assert.equal($('#file-preview-title').textContent, 'data.txt'); assert(!$('.file-info').hidden, 'the details stay open for the next file');
});

test('the larger controls of a touch screen leave the bar at a larger width', async () => {
  for (const [touch, place] of [[false, 'header'], [true, '.file-info-tools']]) {
    const { d, A } = await withServerFiles([serverFile('notes', 'notes.md', 'markdown')], {}, { media: windowOf(850, touch) });
    A.previewAttachment('BIR-079', 'notes'); assert(d.querySelector(`.file-dialog ${place} > .file-toolbar`), place);
  }
});

test('a live re-read of attachments that lost access stays quiet', async () => {
  let reads = 0;
  const t = bootApp({ route: 'task/BIR-079', prepare: D => { D.tasks.find(item => item.id === 'BIR-079').internalId = 'bir-079'; }, api: { attachments: async () => { if (++reads > 1) throw new ApiError('task not found', { status: 404, code: 'not_found' }); return { items: [] }; } } });
  const notices = []; t.A.toast = (text, kind) => notices.push([text, kind]);
  await waitFor(() => reads === 1, 'the page reads its attachments'); await settle();
  filesChanged(t);
  await waitFor(() => reads === 2, 'a live update reads them again'); await settle();
  assert.deepEqual(notices, [], 'leaving the project explains the change, not a failed read');
});

test('image files show their thumbnail, or the original when there is none', async () => {
  const image = (id, overrides) => ({ id, name: `${id}.png`, size: 5, mediaType: 'image/png', previewKind: 'image', isEphemeral: false, uploadedBy: 'taylorwu', uploadedAt: 1, lastAccessedAt: 1, state: 'available', revision: 1, contentUrl: `/content/${id}`, downloadUrl: `/download/${id}`, ...overrides });
  const t = bootApp({ route: 'task/BIR-079', prepare: D => { D.tasks.find(item => item.id === 'BIR-079').internalId = 'bir-079'; }, api: { attachments: async () => ({ items: [image('photo', { thumbnailUrl: '/thumbnail/photo' }), image('spinner', { mediaType: 'image/gif' })] }) } });
  await waitFor(() => t.d.querySelectorAll('.attachment-thumbnail img').length === 2, 'both images render');
  assert.deepEqual([...t.d.querySelectorAll('.attachment-thumbnail img')].map(img => img.getAttribute('src')), ['/thumbnail/photo', '/content/spinner']);
});

test('a file Undo that meets a busy server offers Undo again, with the same key', async () => {
  const file = { id: 'f1', name: 'notes.txt', size: 5, mediaType: 'text/plain', previewKind: 'text', isEphemeral: false, uploadedBy: 'taylorwu', uploadedAt: 1, lastAccessedAt: 1, state: 'available', revision: 3, contentUrl: '/content', downloadUrl: '/download' };
  let listed = [file];
  const restores = [];
  const t = bootApp({ route: 'task/BIR-079', prepare: D => { D.tasks.find(item => item.id === 'BIR-079').internalId = 'bir-079'; }, api: {
    attachments: async () => ({ items: listed }),
    deleteAttachment: async () => { listed = []; return {}; },
    restoreAttachment: async (_id, input) => { restores.push(input.idempotencyKey); if (restores.length === 1) throw new ApiError('Busy', { status: 503, code: 'unavailable', uncertain: true }); listed = [{ ...file, revision: 5 }]; return listed[0]; },
  } });
  const notices = []; t.A.toast = (text, kind, options) => notices.push({ text, kind, options });
  await waitFor(() => (t.D.tasks.find(item => item.id === 'BIR-079').attachments || []).length === 1, 'the file is listed');
  t.A.delAttachment('BIR-079', 0); t.d.querySelector('[data-confirm-accept]').click();
  await waitFor(() => notices.some(notice => notice.text === 'Attachment deleted'), 'the delete completes');
  notices.find(notice => notice.text === 'Attachment deleted').options.action.run();
  await waitFor(() => notices.at(-1).kind === 'error', 'the restore fails');
  assert.equal(notices.at(-1).options.action.label, 'Undo');
  notices.at(-1).options.action.run();
  await waitFor(() => notices.some(notice => notice.text === 'Attachment restored'), 'the second try restores it');
  assert.equal(restores.length, 2); assert.equal(restores[1], restores[0]);
});

test('a deleted file offers Undo, which restores it at the revision its deletion left', async () => {
  const file = { id: 'f1', name: 'notes.txt', size: 5, mediaType: 'text/plain', previewKind: 'text', isEphemeral: false, uploadedBy: 'taylorwu', uploadedAt: 1, lastAccessedAt: 1, state: 'available', revision: 3, contentUrl: '/content', downloadUrl: '/download' };
  let listed = [file];
  const restores = [];
  const t = bootApp({ route: 'task/BIR-079', prepare: D => { D.tasks.find(item => item.id === 'BIR-079').internalId = 'bir-079'; }, api: {
    attachments: async () => ({ items: listed }),
    deleteAttachment: async () => { listed = []; return {}; },
    restoreAttachment: async (id, input) => { restores.push([id, input.expectedRevision, typeof input.idempotencyKey]); listed = [{ ...file, revision: 5 }]; return listed[0]; },
  } });
  const notices = []; t.A.toast = (text, kind, options) => notices.push({ text, kind, options });
  await waitFor(() => (t.D.tasks.find(item => item.id === 'BIR-079').attachments || []).length === 1, 'the file is listed');
  t.A.delAttachment('BIR-079', 0);
  assert.match(t.d.querySelector('#confirmation-description').textContent, /undo this right after/);
  t.d.querySelector('[data-confirm-accept]').click();
  await waitFor(() => notices.some(notice => notice.text === 'Attachment deleted'), 'the delete completes');
  const deleted = notices.find(notice => notice.text === 'Attachment deleted');
  assert.equal(deleted.options.action.label, 'Undo');
  deleted.options.action.run();
  await waitFor(() => notices.some(notice => notice.text === 'Attachment restored'), 'the restore completes');
  assert.deepEqual(restores, [['f1', 4, 'string']]);
  await waitFor(() => t.D.tasks.find(item => item.id === 'BIR-079').attachments?.[0]?.revision === 5, 'the list is read again');
});

test('a text preview read from the server names the person the page shows', async () => {
  const file = { id: 'f1', name: 'notes.txt', size: 5, mediaType: 'text/plain', previewKind: 'text', isEphemeral: false, uploadedBy: 'taylorwu', uploadedAt: 1, lastAccessedAt: 1, state: 'available', revision: 1, contentUrl: '/content', sourceUrl: '/source', downloadUrl: '/download' };
  const reads = [];
  const t = bootApp({ route: 'task/BIR-079', prepare: D => { D.tasks.find(item => item.id === 'BIR-079').internalId = 'bir-079'; }, api: { attachments: async () => ({ items: [file] }) }, setup: w => {
    w.fetch = async (url, options) => { reads.push([url, new w.Headers(options.headers).get('X-Oneloop-User')]); return { ok: true, arrayBuffer: async () => new TextEncoder().encode('notes').buffer }; };
  } });
  await waitFor(() => (t.D.tasks.find(item => item.id === 'BIR-079').attachments || []).length === 1, 'the file is listed');
  t.A.previewAttachment('BIR-079', 'f1');
  await waitFor(() => reads.length === 1, 'the preview reads the text');
  assert.deepEqual(reads, [['/source', t.D.session.userId]]);
});

test('the Temporary switch in a file preview changes the file', async () => {
  const file = { id: 'f1', name: 'notes.txt', size: 5, mediaType: 'text/plain', previewKind: 'text', isEphemeral: false, uploadedBy: 'taylorwu', uploadedAt: 1, lastAccessedAt: 1, state: 'available', revision: 1, contentUrl: '/content', sourceUrl: '/source', downloadUrl: '/download' };
  const t = bootApp({ route: 'task/BIR-079', actions: true, api: { attachments: async () => ({ items: [file] }) }, setup: w => { w.fetch = async () => ({ ok: true, arrayBuffer: async () => new TextEncoder().encode('notes').buffer }); } });
  await waitFor(() => (t.D.tasks.find(item => item.id === 'BIR-079').attachments || []).length === 1, 'the file is listed');
  t.A.previewAttachment('BIR-079', 'f1');
  t.d.querySelector('.file-dialog [data-file-ephemeral]').click();
  const sent = t.calls.filter(call => call.method === 'updateAttachment').map(call => call.args);
  assert.equal(JSON.stringify(sent), JSON.stringify([['f1', { isEphemeral: true, expectedRevision: 1 }]]));
});

test('closing a preview gives focus back to its file name after a live update drew the list again', async () => {
  const t = await withServerFiles([serverFile('notes', 'notes.txt', 'text')], { '/source/notes': 'notes' });
  const opener = t.d.querySelector('.attachment-title');
  opener.focus(); t.A.previewAttachment('BIR-079', 'notes');
  filesChanged(t);
  await waitFor(() => !opener.isConnected, 'the live read draws the list again');
  t.d.querySelector('[data-file-close]').click();
  assert.equal(t.d.activeElement, t.d.querySelector('.attachment-title'));
});

test('each control of a file, and Upload, keeps focus when a change from elsewhere draws the files again', async context => {
  const files = [serverFile('hello', 'hello.txt', 'text'), serverFile('world', 'world.md', 'markdown')];
  // A live read waits for the page's comments and reads the activity too, so both land before the next change reads again.
  const t = await withServerFiles(files, {}, { api: { attachments: async () => ({ items: files }), comments: async () => ({ items: [], nextCursor: null }), taskActivity: async () => ({ visits: [] }) } });
  context.mock.timers.enable({ apis: ['setTimeout'] });
  for (const control of ['[data-attachment-id="world"] .attachment-grip', '[data-attachment-id="world"] .attachment-title', '[data-attachment-id="world"] .attachment-menu-button', '.attachment-upload']) {
    const old = t.d.querySelector(control); old.focus();
    filesChanged(t);
    // The live read waits a moment, so that changes made together read once.
    for (let step = 0; step < 3; step++) { context.mock.timers.tick(100); await settle(); }
    assert.equal(old.isConnected, false, `${control}: the live read draws the files again`);
    assert.equal(t.d.activeElement, t.d.querySelector(control), control);
  }
  context.mock.timers.reset();
});

test('focus stays on a file\'s control when the server answers a move, and goes to the file in its place when it is deleted', async () => {
  let listed = [serverFile('hello', 'hello.txt', 'text'), serverFile('world', 'world.md', 'markdown')];
  const t = await withServerFiles(listed, {}, { api: { attachments: async () => ({ items: listed }), deleteAttachment: async () => { listed = listed.filter(file => file.id !== 'world'); return {}; } } });
  const grip = t.d.querySelector('[data-reorder-file="hello"]');
  grip.focus(); grip.dispatchEvent(new t.w.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
  // The person moves on to the file's name before the server answers.
  t.d.querySelector('[data-attachment-id="hello"] .attachment-title').focus();
  await answerLast(t, 'reorderAttachment', { items: [listed[1], listed[0]] });
  assert.equal(t.d.activeElement, t.d.querySelector('[data-attachment-id="hello"] .attachment-title'));
  // World is first now.
  t.d.querySelector('[data-attachment-id="world"] .attachment-menu-button').focus();
  t.A.delAttachment('BIR-079', t.task.attachments.findIndex(file => file.id === 'world'));
  t.d.querySelector('[data-confirm-accept]').click();
  await waitFor(() => !t.d.querySelector('[data-attachment-id="world"]'), 'the file is deleted');
  assert.equal(t.d.activeElement, t.d.querySelector('[data-attachment-id="hello"] .attachment-menu-button'));
});

test('a control that an upload\'s new state hides gives its focus to the row\'s next one: Cancel to Retry, and Retry to Cancel', async () => {
  const t = bootApp({ route: 'task/BIR-079', api: { attachments: async () => ({ items: [] }) } });
  const control = action => t.d.querySelector(`[data-upload-action="${action}"]`);
  t.A.attachFiles('BIR-079', { files: [new t.w.File(['notes'], 'notes.txt', { type: 'text/plain' })], value: '' });
  await waitFor(() => t.calls.some(call => call.method === 'uploadAttachment' && !call.settled), 'the upload was sent');
  control('cancel').focus();
  t.calls.filter(call => call.method === 'uploadAttachment').at(-1).reject(new ApiError('The server is busy', { status: 503, code: 'unavailable' }));
  await waitFor(() => control('cancel').hidden, 'the upload fails');
  assert.equal(t.d.activeElement, control('retry'), 'Cancel of an upload that failed');
  control('retry').click();
  await waitFor(() => !control('cancel').hidden, 'the upload starts again');
  assert.equal(t.d.activeElement, control('cancel'), 'Retry of an upload that starts again');
});

test('when an upload ends or is dismissed, focus on its controls goes to Upload', async () => {
  const t = bootApp({ route: 'task/BIR-079', api: { attachments: async () => ({ items: [] }) } });
  const send = async () => {
    t.A.attachFiles('BIR-079', { files: [new t.w.File(['notes'], 'notes.txt', { type: 'text/plain' })], value: '' });
    await waitFor(() => t.calls.some(call => call.method === 'uploadAttachment' && !call.settled), 'the upload was sent');
  };
  await send();
  t.d.querySelector('[data-upload-action="cancel"]').focus();
  t.answer('uploadAttachment', serverFile('f1', 'notes.txt', 'text'));
  await waitFor(() => !t.d.querySelector('.upload-row'), 'the upload ends');
  assert.equal(t.d.activeElement, t.d.querySelector('.attachment-upload'), 'Cancel of an upload that ended');
  await send();
  t.calls.filter(call => call.method === 'uploadAttachment').at(-1).reject(new ApiError('The server is busy', { status: 503, code: 'unavailable' }));
  await waitFor(() => !t.d.querySelector('[data-upload-action="remove"]').hidden, 'the failed upload offers Dismiss');
  t.d.querySelector('[data-upload-action="remove"]').focus(); t.d.querySelector('[data-upload-action="remove"]').click();
  assert.equal(t.d.querySelector('.upload-row'), null);
  assert.equal(t.d.activeElement, t.d.querySelector('.attachment-upload'), 'Dismiss');
});
