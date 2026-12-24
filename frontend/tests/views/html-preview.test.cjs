// views/html-preview.js: the script that the server adds to every HTML preview.
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM, source, tick } = require('../support/dom.cjs');

/** A previewed page with `body`, in which the added script ran first. `asked` lists what it asks of the app. */
function page(body = '') {
  const asked = [];
  const { window: w } = new JSDOM(`<!doctype html><script>${source('html-preview')}</script>${body}`, {
    url: 'http://localhost/api/attachments/f/preview/html', runScripts: 'dangerously',
    beforeParse: w => { w.postMessage = (data, origin) => { assert.equal(origin, 'http://localhost'); asked.push({ ...data }); }; },
  });
  // jsdom can't follow a link, so the page's last listener stops it from trying.
  w.addEventListener('click', event => event.preventDefault());
  return { w, d: w.document, asked };
}

test('a page asks the app to open each address someone goes to, as it is written', async () => {
  const { w, d, asked } = page(`
    <a id="site" href="https://example.com/a?b#c">Site</a> <a href="notes.html"><b id="file">File</b></a>
    <svg><a xlink:href="https://example.com/svg"><text id="chart">Chart</text></a></svg> <map><area id="map" href="https://example.com/map"></map>
    <p onclick="event.stopPropagation()"><a id="row" target="_blank" href="https://example.com/row">Row</a></p>
    <a id="part" href="#part">Part</a> <a id="top" href="">Top</a> <a id="script" href=" javascript:void 0">Script</a> <a id="plain">Plain</a>
    <a id="own" href="https://example.com/own" onclick="event.preventDefault()">Own</a>
    <p onclick="event.stopPropagation(); event.preventDefault()"><a id="used" href="https://example.com/used">Used</a></p>`);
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
  // The browser keeps the links that stay inside the page, and the page those it handles.
  for (const id of ['part', 'top', 'script', 'plain', 'own', 'used']) assert.deepEqual(await press(id), [], id);

  asked.length = 0;
  assert.equal(w.open('https://example.com/window'), null); w.open(); w.open('');
  assert.deepEqual(asked, [{ oneloop: 'open', address: 'https://example.com/window' }]);
});

test('Escape goes to the app, unless the page used it', async () => {
  const { w, d, asked } = page('<input id="find"><div id="menu"></div>');
  const escape = async (options = {}) => {
    asked.length = 0;
    d.getElementById('find').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...options }));
    await tick(); await tick();
    return asked.map(message => message.oneloop);
  };
  assert.deepEqual(await escape(), ['escape']);
  assert.deepEqual(await escape({ key: 'Enter' }), []);
  assert.deepEqual(await escape({ isComposing: true }), [], 'it ends a composition');
  d.addEventListener('keydown', () => d.getElementById('menu').remove(), { once: true });
  assert.deepEqual(await escape(), [], 'it closed something in the page');
  d.addEventListener('keydown', event => event.preventDefault(), { once: true });
  assert.deepEqual(await escape(), [], 'the page handled it');
  assert.deepEqual(await escape(), ['escape']);
});

test('a page keeps what it stores until it closes', () => {
  const { w } = page();
  for (const storage of [w.localStorage, w.sessionStorage]) {
    assert.equal(storage.getItem('tab'), null);
    storage.setItem('tab', 2); storage.theme = 'dark';
    assert.deepEqual([storage.getItem('tab'), storage.tab, storage.getItem('theme'), storage.length, storage.key(0), storage.key(5)], ['2', '2', 'dark', 2, 'tab', null]);
    storage.removeItem('tab'); assert.equal(storage.getItem('tab'), null);
    storage.clear(); assert.equal(storage.length, 0);
    // A name that every object has is no stored value.
    assert.equal(storage.getItem('toString'), null);
  }
  assert.notEqual(w.localStorage, w.sessionStorage);
});
