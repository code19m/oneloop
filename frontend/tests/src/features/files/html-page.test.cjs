// src/features/files/html-page.js: the frame of an uploaded HTML page, and what the page asks of the app.
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootApp, deferred, waitFor, settle } = require('../../../support/dom.cjs');

const DOCS = 'https://example.com/docs';

/**
 * The file view with an HTML page that has started, unless `starts` is false.
 * The server lists `links` as the addresses written in it, can't when `links`
 * is null, and is out of reach once `offline` settles. `say` gives the app a
 * message as the page does, and `ask` asks it to open an address a second later;
 * `opened` lists the tabs it opens, `clock` is its time, and `show` brings
 * another file in the page's place.
 */
async function withPage(links = [], { starts = true, offline = null } = {}) {
  const opened = [], requests = [], notices = [];
  const t = bootApp({
    setup: w => {
      w.open = (...args) => { opened.push(args); };
      w.fetch = async (url, options) => {
        requests.push([new URL(url, w.location.href).pathname, options]);
        if (offline) { await offline; throw new TypeError('Failed to fetch'); }
        return { ok: !url.endsWith('/links') || !!links, json: async () => ({ links }) };
      };
    },
  });
  const file = { id: 'report', name: 'report\u202e.html', size: 15, previewKind: 'html', url: '/source', sourceUrl: '/source', htmlPreviewUrl: '/api/attachments/report/preview/html', downloadUrl: '/download' };
  const previews = t.module('src/features/files/preview.js');
  let stays = true;
  const show = shown => previews.previewFile({ file: shown, address: '#/task/BIR-079?file=x', place: 'BIR-079', files: [file], details: '', stays: () => stays, session: () => t.D.session, open() {}, closed() {}, notify: text => notices.push(text) });
  show(file);
  const frame = () => t.d.querySelector('iframe');
  await waitFor(() => requests.length, 'the page is on its way');
  const clock = { now: 0 }; t.w.performance.now = () => clock.now;
  /** The page's own first message, or another window's, brings a port. */
  const start = (source = frame().contentWindow, port = {}) => { t.w.dispatchEvent(Object.defineProperty(new t.w.MessageEvent('message', { data: { oneloop: 'start' }, source }), 'ports', { value: [port] })); return port; };
  let port = null;
  const page = {
    ...t, clock, frame, opened, requests, notices, start, show,
    /** Go to another page of the app. */
    away() { stays = false; previews.checkPreview(); },
    begin() { port = start(); },
    say: (data, event = {}) => port.onmessage({ data, ...event }),
    ask: (address, event) => { clock.now += 1000; page.say({ oneloop: 'open', address }, event); },
    question: () => t.d.querySelector('.confirm-dialog'),
    view: () => t.d.querySelector('.file-overlay:not([data-motion-exiting])'),
    shown: () => t.d.querySelector('.document-preview'),
  };
  if (starts) page.begin();
  await settle();
  return page;
}

test('an HTML page runs its scripts in a frame that reaches neither the app nor another site', async () => {
  const { frame, requests } = await withPage();
  const { sandbox, allow, referrerpolicy, title, tabindex, src } = Object.fromEntries([...frame().attributes].map(({ name, value }) => [name, value]));
  assert.deepEqual({ sandbox, allow, referrerpolicy, title, tabindex }, { sandbox: 'allow-scripts allow-forms', allow: 'clipboard-write *', referrerpolicy: 'no-referrer', title: 'report.html preview', tabindex: '0' });
  assert.equal(src, 'http://localhost/api/attachments/report/preview/html');
  const [, options] = requests.find(([path]) => path === '/api/attachments/report/preview/links');
  assert.equal(options.headers['X-Oneloop-Background'], '1', 'reading its links is no activity');
});

test('a page shows and takes the keys once it starts, unless someone has moved on', async () => {
  const waiting = await withPage([], { starts: false });
  assert.equal(waiting.shown().textContent, 'Loading preview…'); assert.equal(waiting.d.activeElement.getAttribute('aria-label'), 'Close file preview', 'Escape works while the page loads');
  waiting.begin();
  assert.equal(waiting.shown().textContent, ''); assert.equal(waiting.d.activeElement, waiting.frame());

  const reading = await withPage([], { starts: false }), details = reading.d.querySelector('[data-file-details]');
  details.focus(); reading.begin(); assert.equal(reading.d.activeElement, details);

  const plain = await withPage([], { starts: false });
  plain.frame().dispatchEvent(new plain.w.Event('load')); assert.equal(plain.shown().textContent, '', 'the browser\'s own error page says nothing');
});

test('an address written in the file and the app\'s own pages open at once in a new tab, and a script\'s own address asks first', async () => {
  const { ask, opened, question } = await withPage(['https://example.com/docs#start']);
  for (const [address, opens = new URL(address).href] of [
    ['https://example.com/docs#start'], ['https://EXAMPLE.com:443/docs#start'], ['http://localhost/#/task/BIR-079', '/#/task/BIR-079'], ['http://localhost/?typed#/board', '/#/board'],
    ['http://localhost/api/attachments/other/preview/html'], ['http://localhost/api/projects/p1/knowledge/preview/html?path=a.html'],
    ['/#/task/BIR-079', '/#/task/BIR-079'], ['/task/BIR-079', '/#/task/BIR-079'], ['/api/attachments/other/preview/html', 'http://localhost/api/attachments/other/preview/html'],
  ]) {
    ask(address);
    assert.deepEqual(opened.splice(0), [[opens, '_blank', 'noopener,noreferrer']], address);
    assert.equal(question(), null);
  }
  for (const [address, asks = address] of [['https://example.com/docs#typed'], ['https://example.com/docs?typed#start'], ['http://localhost/api/attachments/other/content'], ['http://localhost:81/#/board'], ['//example.com/docs', 'http://example.com/docs']]) {
    ask(address);
    assert.deepEqual(opened, [], address);
    assert.equal(question().querySelector('.confirm-address').textContent, asks);
    question().querySelector('[data-link-cancel]').click();
    assert.equal(question(), null);
  }
});

test('without the list of its links, a page\'s every link to another site asks first', async () => {
  const { ask, opened, question } = await withPage(null);
  ask(DOCS);
  assert.deepEqual(opened, []); assert(question());
});

test('a link that can\'t open says why', async () => {
  const { ask, notices, opened, question } = await withPage();
  for (const [address, why] of [
    ['notes.html', 'This link leads to another file, so it didn’t open.'], ['/img/logo.png', 'This link leads to another file, so it didn’t open.'], ['/', 'This link leads to another file, so it didn’t open.'],
    ['mailto:ann@example.com', 'This link doesn’t lead to a website, so it didn’t open.'], ['javascript:alert(1)', 'This link doesn’t lead to a website, so it didn’t open.'],
    ['data:text/csv,a', 'A preview can’t save files. Download the page and open it to do that.'], ['blob:null/1', 'A preview can’t save files. Download the page and open it to do that.'],
    [`https://example.com/${'a'.repeat(481)}`, 'This link is too long to check, so it didn’t open.'],
  ]) { ask(address); assert.deepEqual(notices.splice(0), [why], address); }
  assert.deepEqual([opened, question()], [[], null]);
  ask(`https://example.com/${'a'.repeat(480)}`); assert(question(), 'a question shows up to 500 characters');
});

test('the question shows the whole address, and Open counts a press that starts once it could be read', async () => {
  const { w, d, ask, clock, frame, opened, question, view } = await withPage();
  const address = 'https://docs.example.com/find?q=%3Cb%3E%D0%BF%D0%BB%D0%B0%D0%BD%3C/b%3E%20%E2%80%AE1';
  ask(address);
  assert.equal(question().querySelector('h2').textContent, 'Open docs.example.com?');
  assert.equal(question().querySelector('.confirm-address').textContent, 'https://docs.example.com/find?q=<b>план</b>%20%E2%80%AE1', 'its letters as people write them, without the ones that would move others');
  assert.match(question().textContent, /A script made this address\. It can contain what you typed\./);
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

test('a link opens only after a press in the page, which the browser vouches for where it can', async () => {
  const { w, ask, opened } = await withPage([DOCS]);
  const press = { isActive: true }; Object.defineProperty(w.navigator, 'userActivation', { value: press });
  /** Whether a link opens when the browser says `vouched` of the page, or nothing, and the page says `pressed`. */
  const opens = (vouched, pressed) => { ask(DOCS, { data: { oneloop: 'open', address: DOCS, pressed }, ...(vouched === undefined ? {} : { userActivation: vouched && { isActive: vouched === 'pressed' } }) }); return opened.splice(0).length === 1; };
  assert(opens('pressed', false)); assert(!opens('idle', true), 'a press in the app is none in the page'); assert(!opens(null, true));
  // Safari and Firefox say nothing of the page, so there its own word counts too.
  assert(opens(undefined, true)); assert(opens(undefined, undefined)); assert(!opens(undefined, false));
  press.isActive = false; assert(!opens(undefined, true));
});

test('Escape closes the question, then the file, and the question goes with its page', async () => {
  const { w, d, ask, say, begin, frame, question, view, away } = await withPage();
  frame().dispatchEvent(new w.Event('load'));
  const escape = () => d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  ask(DOCS); escape();
  assert.equal(question(), null); assert(view(), 'the file stays');
  ask(DOCS); say({ oneloop: 'escape' });
  assert(question() && view(), 'the page can\'t close a file under the question');
  say({ oneloop: 'left' }); assert.equal(question(), null); assert(!view().inert);
  await waitFor(frame, 'the page shows again'); begin();
  ask(DOCS); assert(question());
  away(); await settle();
  assert.deepEqual([question(), view(), d.getElementById('app').inert], [null, null, false], 'another page takes both away');
});

test('another file that takes the place of a page takes its question away and gets the focus', async () => {
  const { d, ask, question, show, view } = await withPage();
  ask(DOCS); assert(question());
  show({ id: 'data', name: 'data.zip', size: 1, url: '/data' }); await settle();
  assert.equal(question(), null); assert.equal(d.activeElement, view().querySelector('[data-file-close]'));
});

test('a page that leaves its frame shows again, unless it leaves as it opens', async () => {
  const { w, clock, frame, begin, say, shown } = await withPage();
  const left = async () => { const old = frame(); say({ oneloop: 'left' }); await settle(); await settle(); assert.notEqual(frame(), old); };
  frame().dispatchEvent(new w.Event('load')); clock.now += 500; await left();
  assert(frame(), 'a page that someone reloads'); begin();
  frame().dispatchEvent(new w.Event('load')); clock.now += 499; await left();
  assert.equal(shown().textContent, 'This page goes to another address as it opens. Use Source or download the file.'); assert.equal(frame(), null);

  const quick = await withPage(); quick.say({ oneloop: 'left' });
  assert.match(quick.shown().textContent, /goes to another address as it opens/, 'a page that leaves before it has loaded');
});

test('a page that goes to another address after a press gets a word about it, which the browser gives to nobody', async () => {
  const { w, d, clock, frame, notices, question, ask, away } = await withPage(), press = { isActive: true };
  Object.defineProperty(w.navigator, 'userActivation', { value: press });
  const goes = (wait = 1000, effectiveDirective = 'frame-src') => { clock.now += wait; d.dispatchEvent(Object.assign(new w.Event('securitypolicyviolation'), { effectiveDirective })); return notices.splice(0); };
  assert.deepEqual(goes(), [], 'before it has loaded, the note in its place says so');
  frame().dispatchEvent(new w.Event('load')); assert.deepEqual(goes(499), []);
  const said = ['A preview can’t go to another address. Download the page and open it to do that.'];
  assert.deepEqual(goes(1), said); assert.deepEqual(goes(999), []); assert.deepEqual(goes(1), said);
  assert.deepEqual(goes(1000, 'img-src'), []); press.isActive = false; assert.deepEqual(goes(), []); press.isActive = true;
  ask(DOCS); assert(question()); assert.deepEqual(goes(), []); question().querySelector('[data-link-cancel]').click();
  away(); assert.deepEqual(goes(), []);
});

test('a page that the server is out of reach for says so, unless it has started', async () => {
  for (const starts of [false, true]) {
    const offline = deferred(), { frame, shown } = await withPage([], { starts, offline: offline.promise });
    offline.resolve(); await settle(); assert.equal(!!frame(), starts); assert.equal(shown().textContent, starts ? '' : 'Preview unavailable. Download the original file.');
  }
  const { frame, shown } = await withPage(null, { starts: false }); assert(frame()); assert.equal(shown().textContent, 'Loading preview…', 'the list of links alone is no reason');
});

test('only a page that shows is answered', async () => {
  const { w, d, start, say, ask, frame, opened, view } = await withPage([DOCS]);
  const other = d.createElement('iframe'); d.body.append(other);
  for (const source of [w, other.contentWindow, null]) assert.equal(start(source).onmessage, undefined);
  other.remove();
  for (const data of [null, 'open', {}, { oneloop: 'close' }]) say(data);
  assert.deepEqual(opened, []); assert(view());
  say({ oneloop: 'escape' }); assert.equal(view(), null, 'Escape in the page closes the file'); assert.equal(frame(), null);
  ask(DOCS); assert.deepEqual(opened, [], 'a page that is gone opens nothing');
});
