// src/features/files/html-page.js: the frame of an uploaded HTML page, and what the page asks of the app.
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootApp, waitFor, settle } = require('../../../support/dom.cjs');

/**
 * The file view with an HTML page, whose server lists `links` as the addresses
 * written in it, or can't when `links` is null. `say` sends the app a message
 * as the page does, and `ask` asks it to open an address a second later;
 * `opened` lists the tabs it opens, and `clock` is its time.
 */
async function withPage(links = []) {
  const opened = [], requests = [];
  const t = bootApp({
    setup: w => {
      w.open = (...args) => { opened.push(args); };
      w.fetch = async (url, options) => {
        requests.push([new URL(url, w.location.href).pathname, options]);
        return { ok: !url.endsWith('/links') || !!links, json: async () => ({ links }), arrayBuffer: async () => new TextEncoder().encode('<h1>Report</h1>').buffer };
      };
    },
  });
  const file = { id: 'report', name: 'report\u202e.html', size: 15, previewKind: 'html', url: '/source', sourceUrl: '/source', htmlPreviewUrl: '/api/attachments/report/preview/html', downloadUrl: '/download' };
  t.module('src/features/files/preview.js').previewFile({ file, place: 'BIR-079', files: [file], details: '', canRead: () => true, session: () => t.D.session, open() {} });
  await waitFor(() => t.d.querySelector('iframe'), 'the page shows');
  await settle();
  const clock = { now: 0 }; t.w.performance.now = () => clock.now;
  const frame = () => t.d.querySelector('iframe');
  const say = (data, source = frame().contentWindow) => t.w.dispatchEvent(new t.w.MessageEvent('message', { data, source }));
  return {
    ...t, clock, frame, opened, requests, say,
    ask: address => { clock.now += 1000; say({ oneloop: 'open', address }); },
    question: () => t.d.querySelector('.confirm-dialog'),
    view: () => t.d.querySelector('.file-overlay:not([data-motion-exiting])'),
  };
}

test('an HTML page runs its scripts in a frame that reaches neither the app nor another site', async () => {
  const { d, frame, requests } = await withPage();
  const { sandbox, allow, referrerpolicy, title, tabindex, src } = Object.fromEntries([...frame().attributes].map(({ name, value }) => [name, value]));
  assert.deepEqual({ sandbox, allow, referrerpolicy, title, tabindex }, { sandbox: 'allow-scripts allow-forms', allow: 'clipboard-write *', referrerpolicy: 'no-referrer', title: 'report.html preview', tabindex: '0' });
  assert.equal(src, 'http://localhost/api/attachments/report/preview/html');
  assert.equal(d.activeElement, frame(), 'the page takes the keys');
  const [, options] = requests.find(([path]) => path === '/api/attachments/report/preview/links');
  assert.equal(options.headers['X-Oneloop-Background'], '1', 'reading its links is no activity');
});

test('an address written in the file and the app\'s own pages open at once in a new tab, and a script\'s own address asks first', async () => {
  const { ask, opened, question } = await withPage(['https://example.com/docs#start']);
  for (const address of [
    'https://example.com/docs#start', 'https://EXAMPLE.com:443/docs#start', 'http://localhost/#/task/BIR-079',
    'http://localhost/api/attachments/other/preview/html', 'http://localhost/api/projects/p1/knowledge/preview/html?path=a.html',
  ]) {
    ask(address);
    assert.deepEqual(opened.splice(0), [[new URL(address).href, '_blank', 'noopener,noreferrer']], address);
    assert.equal(question(), null);
  }
  for (const address of ['https://example.com/docs#typed', 'https://example.com/docs?typed#start', 'http://localhost/?typed#/board', 'http://localhost/api/attachments/other/content', 'http://localhost:81/#/board']) {
    ask(address);
    assert.deepEqual(opened, [], address);
    assert.equal(question().querySelector('.confirm-address').textContent, new URL(address).href);
    question().querySelector('[data-link-cancel]').click();
    assert.equal(question(), null);
  }
});

test('without the list of its links, a page\'s every link to another site asks first', async () => {
  const { ask, opened, question } = await withPage(null);
  ask('https://example.com/docs');
  assert.deepEqual(opened, []); assert(question());
});

test('a link that no tab shows does nothing, and one that can\'t open says why', async () => {
  const { d, ask, opened, question } = await withPage();
  const said = () => [...d.querySelectorAll('.toast')].map(toast => toast.textContent).join();
  for (const address of ['mailto:ann@example.com', 'javascript:alert(1)', 'data:text/html,hi']) ask(address);
  assert.equal(said(), '');
  ask('notes.html'); assert.match(said(), /Relative links need the original project files\./);
  ask(`https://example.com/${'a'.repeat(481)}`); assert.match(said(), /This link is too long to check, so it didn’t open\./);
  assert.deepEqual([opened, question()], [[], null]);
  ask(`https://example.com/${'a'.repeat(480)}`); assert(question(), 'a question shows up to 500 characters');
});

test('the question shows the whole address, and Open counts a press that starts once it could be read', async () => {
  const { w, d, ask, clock, frame, opened, question, view } = await withPage();
  const address = 'https://docs.example.com/find?q=%3Cb%3E1042%3C/b%3E';
  ask(address);
  assert.equal(question().querySelector('h2').textContent, 'Open docs.example.com?');
  assert.match(question().textContent, /https:\/\/docs\.example\.com\/find\?q=%3Cb%3E1042%3C\/b%3E\s*A script made this address\. It can contain what you typed\./);
  assert.equal(d.activeElement.textContent, 'Cancel');
  assert(view().inert && d.getElementById('app').inert, 'nothing behind it takes input');
  /** Press Open from `start` to `end`, in milliseconds after now. */
  const press = (start, end) => {
    const button = question().querySelector('[data-link-open]');
    clock.now += start; button.dispatchEvent(new w.Event('pointerdown', { bubbles: true }));
    clock.now += end - start; button.click();
  };
  press(100, 700); assert.deepEqual(opened, [], 'the second press of a double click');
  press(100, 200); assert.deepEqual(opened, [[address, '_blank', 'noopener,noreferrer']]);
  await settle();
  assert.equal(question(), null); assert.equal(d.activeElement, frame()); assert(!view().inert); assert(d.getElementById('app').inert, 'the file still covers the page');
  // A press that assistive technology makes has no start.
  ask(address); clock.now += 600; question().querySelector('[data-link-open]').click(); assert.equal(opened.length, 2);
});

test('one press opens one address, and none while a question shows or behind another tab', async () => {
  const { d, clock, opened, question, say } = await withPage(['https://example.com/a', 'https://example.com/b']);
  const open = address => say({ oneloop: 'open', address });
  open('https://example.com/a'); open('https://example.com/b'); clock.now += 999; open('https://example.com/b');
  assert.deepEqual(opened.splice(0).map(([address]) => address), ['https://example.com/a']);
  clock.now += 1; open('https://example.com/typed'); clock.now += 5000;
  open('https://example.com/a'); open('https://example.com/other');
  assert.equal(d.querySelectorAll('.confirm-dialog').length, 1); assert.match(question().textContent, /typed/);
  question().querySelector('[data-link-cancel]').click(); open('https://example.com/a');
  clock.now += 1000; Object.defineProperty(d, 'visibilityState', { configurable: true, value: 'hidden' }); open('https://example.com/a');
  assert.deepEqual([opened, question()], [[], null]);
  delete d.visibilityState; open('https://example.com/a'); assert.equal(opened.length, 1);
});

test('Escape closes the question, then the file, and the question goes with its file', async () => {
  const { w, d, ask, say, question, view } = await withPage();
  const escape = () => d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  ask('https://example.com/a'); escape();
  assert.equal(question(), null); assert(view(), 'the file stays');
  ask('https://example.com/a'); say({ oneloop: 'escape' });
  assert(question() && view(), 'the page can\'t close a file under the question');
  w.dispatchEvent(new w.HashChangeEvent('hashchange'));
  assert.deepEqual([question(), view(), d.getElementById('app').inert], [null, null, false], 'a new address takes both away');
});

test('only a page that shows is answered, and only after a press', async () => {
  const { w, d, ask, say, opened, view } = await withPage(['https://example.com/docs']);
  const other = d.createElement('iframe'); d.body.append(other);
  for (const source of [w, other.contentWindow, null]) { say({ oneloop: 'open', address: 'https://example.com/docs' }, source); say({ oneloop: 'escape' }, source); }
  for (const data of [null, 'open', {}, { oneloop: 'close' }]) say(data);
  const press = { isActive: false }; Object.defineProperty(w.navigator, 'userActivation', { value: press });
  ask('https://example.com/docs');
  assert.deepEqual(opened, []); assert(view());
  press.isActive = true; ask('https://example.com/docs'); assert.equal(opened.length, 1);
  say({ oneloop: 'escape' }); assert.equal(view(), null, 'Escape in the page closes the file');
});
