// views/html-preview.js: the script that the server adds to every HTML preview.
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM, source, tick } = require('../support/dom.cjs');

/**
 * A previewed page with `body`, in which the added script ran first. It gives
 * the app one end of a port, and `asked` lists what it says at the other.
 */
function page(body = '') {
  const asked = [], first = [], port2 = {};
  const { window: w } = new JSDOM(`<!doctype html><script>${source('html-preview')}</script>${body}`, {
    url: 'http://localhost/api/attachments/f/preview/html', runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse: w => {
      w.MessageChannel = class { port1 = { postMessage: data => { asked.push({ ...data }); } }; port2 = port2; };
      w.postMessage = (data, origin, [port]) => { first.push([{ ...data }, origin, port === port2]); };
      // jsdom doesn't know the states of a dialog or a popover that shows.
      const find = w.Document.prototype.querySelector;
      w.Document.prototype.querySelector = function (selector) { return find.call(this, selector === ':is(:popover-open, :modal)' ? '[data-shows-on-top]' : selector); };
    },
  });
  assert.deepEqual(first, [[{ oneloop: 'start' }, 'http://localhost', true]]);
  // jsdom can't follow a link, so the page's last listener stops it from trying.
  const last = event => event.preventDefault();
  w.addEventListener('click', () => { w.removeEventListener('click', last); w.addEventListener('click', last); }, true);
  return { w, d: w.document, asked };
}

test('a page asks the app to open each address someone goes to, as it is written', async () => {
  const { w, d, asked } = page(`
    <a id="site" href="https://example.com/a?b#c">Site</a> <a href="notes.html"><b id="file">File</b></a>
    <svg><a xlink:href="https://example.com/svg"><text id="chart">Chart</text></a></svg> <map><area id="map" href="https://example.com/map"></map>
    <p onclick="event.stopPropagation()"><a id="row" target="_blank" href="https://example.com/row">Row</a></p>
    <a id="part" href="#part">Part</a> <a id="top" target="_blank" href="">Top</a> <a id="script" href=" javascript:void 0">Script</a> <a id="plain">Plain</a>
    <a id="own" href="https://example.com/own" onclick="event.preventDefault()">Own</a>
    <p onclick="event.stopPropagation(); event.preventDefault()"><a id="used" href="https://example.com/used">Used</a></p>
    <a id="routed" href="/pages/two">Two</a><script>addEventListener('click', event => { if (event.target.id === 'routed') event.preventDefault(); });</script>`);
  const press = async (id, button = 0) => {
    asked.length = 0;
    d.getElementById(id).dispatchEvent(new w.MouseEvent(button ? 'auxclick' : 'click', { bubbles: true, cancelable: true, composed: true, button }));
    await tick();
    return asked.map(message => `${message.oneloop} ${message.address}`);
  };
  for (const [id, address] of Object.entries({ site: 'https://example.com/a?b#c', file: 'notes.html', chart: 'https://example.com/svg', map: 'https://example.com/map', row: 'https://example.com/row' })) {
    assert.deepEqual(await press(id), [`open ${address}`], id);
  }
  assert.deepEqual(await press('site', 1), ['open https://example.com/a?b#c'], 'the middle button');
  assert.deepEqual(await press('site', 2), [], 'the right button shows the menu');
  // The browser keeps the links that stay inside the page, and the page those it handles, wherever it listens.
  for (const id of ['part', 'top', 'script', 'plain', 'own', 'used', 'routed']) assert.deepEqual(await press(id), [], id);
  assert.deepEqual(['part', 'top', 'script'].map(id => d.getElementById(id).target), ['_self', '_self', '_self'], 'no new window for a link in the page');

  asked.length = 0;
  assert.equal(w.open('https://example.com/window'), null); w.open(); w.open('');
  const link = d.createElement('a'); link.href = 'https://example.com/made'; link.click();
  assert.deepEqual(asked.map(({ oneloop, address }) => [oneloop, address]), [['open', 'https://example.com/window'], ['open', 'https://example.com/made']], 'a script\'s own window and a link that it never put in the page');
});

test('the keys come back to where they were after a link', () => {
  const { w, d } = page('<input id="find"><a id="site" href="https://example.com">Site</a>');
  d.getElementById('find').focus(); w.open('https://example.com');
  d.getElementById('find').blur(); w.dispatchEvent(new w.FocusEvent('focus'));
  assert.equal(d.activeElement.id, 'find');
});

test('Escape goes to the app, unless the page used it', async () => {
  const { w, d, asked } = page('<input id="find"><div id="menu" class="menu"></div>');
  const menu = d.getElementById('menu');
  const key = (options) => new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...options });
  const escape = async (options = {}) => {
    asked.length = 0;
    d.getElementById('find').dispatchEvent(key(options));
    await tick(); await tick();
    return asked.map(message => message.oneloop);
  };
  /** The page answers the next key with `handler`. */
  const once = handler => d.addEventListener('keydown', handler, { once: true });
  assert.deepEqual(await escape(), ['escape']);
  assert.deepEqual(await escape({ key: 'Enter' }), []);
  assert.deepEqual(await escape({ isComposing: true }), [], 'it ends a composition');
  assert.deepEqual(await escape({ keyCode: 229 }), [], 'it ends a composition in Safari');
  once(() => menu.remove()); assert.deepEqual(await escape(), [], 'it closed something in the page'); d.body.append(menu);
  once(() => { menu.className = ''; }); assert.deepEqual(await escape(), [], 'it changed something in the page');
  once(() => { menu.className = ''; menu.hidden = false; }); assert.deepEqual(await escape(), ['escape'], 'a page with nothing to close writes what is there already');
  once(event => event.preventDefault()); assert.deepEqual(await escape(), [], 'the page handled it');
  menu.setAttribute('data-shows-on-top', ''); assert.deepEqual(await escape(), [], 'the browser closes a dialog or a popover'); menu.removeAttribute('data-shows-on-top');
  assert.deepEqual(await escape(), ['escape']);
});

test('Ctrl+S saves no copy of the page, as in the app', () => {
  const { w, d } = page();
  const pressed = options => { const event = new w.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...options }); d.body.dispatchEvent(event); return event.defaultPrevented; };
  assert(pressed({ key: 's', code: 'KeyS', ctrlKey: true })); assert(pressed({ key: 's', code: 'KeyS', metaKey: true })); assert(pressed({ key: 'ы', code: 'KeyS', ctrlKey: true }), 'on a layout without Latin letters');
  assert(!pressed({ key: 's', code: 'KeyS' })); assert(!pressed({ key: 'o', code: 'KeyS', ctrlKey: true }), 'the letter counts, not its place'); assert(!pressed({ key: 'S', code: 'KeyS', ctrlKey: true, shiftKey: true }));
});

test('a page says when it leaves its frame, and not when the browser only sets it aside', () => {
  const { w, asked } = page();
  const hide = persisted => { asked.length = 0; w.dispatchEvent(Object.assign(new w.Event('pagehide'), { persisted })); return asked.map(message => message.oneloop); };
  assert.deepEqual(hide(true), []); assert.deepEqual(hide(false), ['left']);
});

test('a page keeps what it stores until it closes', () => {
  const { w, d } = page();
  for (const storage of [w.localStorage, w.sessionStorage]) {
    assert.equal(storage.getItem('tab'), null);
    storage.setItem('tab', 2); storage.theme = 'dark'; storage.open = true;
    assert.deepEqual([storage.getItem('tab'), storage.tab, storage.getItem('theme'), storage.open, storage.length, storage.key(0), storage.key(5)], ['2', '2', 'dark', 'true', 3, 'tab', null]);
    storage.removeItem('tab'); assert.equal(storage.getItem('tab'), null);
    storage.clear(); assert.equal(storage.length, 0);
    // A name that every object has is no stored value.
    assert.equal(storage.getItem('toString'), null);
  }
  assert.notEqual(w.localStorage, w.sessionStorage);
  // Real cookies would throw in the page's sandbox.
  d.cookie = 'theme=dark'; assert.equal(d.cookie, '');
});
