import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { openDialog, placeNear, returnFocus } from '../../../src/app/layers.js';

import { tick, useGlobals } from '../../support/helpers.cjs';

const { JSDOM } = createRequire(import.meta.url)('../../support/dom.cjs');

/** The page with a file over it and messages, its document standing in for the global one. */
function page(t) {
  const w = new JSDOM('<div id="app"><header class="topbar"><h1 tabindex="-1">Task</h1></header><button id="behind">Behind</button></div><div class="file-overlay"><button data-file-close>Close</button><iframe></iframe></div><div id="toast-region"><div class="toast-stack"></div></div>').window;
  useGlobals(t, { document: w.document });
  return w;
}
const key = (w, name, shiftKey = false) => { const event = new w.KeyboardEvent('keydown', { key: name, shiftKey, bubbles: true, cancelable: true }); w.document.activeElement.dispatchEvent(event); return event; };

test('a dialog keeps Tab among its enabled controls, answers Escape and takes input from the page, a file and the messages', (t) => {
  const w = page(t), d = w.document, behind = ['#app', '.file-overlay', '.toast-stack'].map((selector) => d.querySelector(selector)), inert = () => behind.map((element) => element.inert);
  const form = d.createElement('form');
  form.innerHTML = '<input id="first"><button type="button" id="middle">Cancel</button><button id="last">Save</button><button id="off" disabled>Off</button>';
  let escapes = 0;
  const dialog = openDialog({ form, onEscape: () => escapes++ });
  assert.equal(dialog.layer.className, 'confirmation-layer');
  assert.deepEqual([...dialog.layer.children].map((child) => child.className), ['scrim', 'confirmation-wrap']);
  assert.equal(form.parentElement.className, 'confirmation-wrap');
  assert.deepEqual(inert(), [true, true, true]);
  d.getElementById('last').focus(); assert(key(w, 'Tab').defaultPrevented); assert.equal(d.activeElement.id, 'first');
  assert(key(w, 'Tab', true).defaultPrevented); assert.equal(d.activeElement.id, 'last');
  d.getElementById('middle').focus(); assert(!key(w, 'Tab').defaultPrevented);
  assert(key(w, 'Escape').defaultPrevented); assert.equal(escapes, 1);
  dialog.close();
  assert(!dialog.layer.isConnected); assert.deepEqual(inert(), [false, false, false]);
  d.getElementById('behind').focus(); key(w, 'Escape'); assert.equal(escapes, 1, 'a closed dialog hears no keys');
});

test('a dialog that closes leaves alone what was inert before it, also when that was freed meanwhile', (t) => {
  const w = page(t), d = w.document, app = d.getElementById('app'), file = d.querySelector('.file-overlay');
  for (const freed of [false, true]) {
    app.inert = true;
    const dialog = openDialog({ form: d.createElement('form'), onEscape() {} });
    // A new address closes the file view, and this frees the page while the question over the view still shows.
    if (freed) app.inert = false;
    dialog.close();
    assert.equal(app.inert, !freed); assert(!file.inert);
  }
});

test('focus goes back to where a dialog opened, or else to what shows: the page, or the file, panel or dialog over it', (t) => {
  const w = page(t), d = w.document, app = d.getElementById('app'), behind = d.getElementById('behind'), heading = d.querySelector('h1');
  const file = d.querySelector('.file-overlay'), close = file.querySelector('button'); file.remove();
  returnFocus(behind); assert.equal(d.activeElement, behind);
  for (const opener of [null, d.body, close]) { behind.focus(); returnFocus(opener); assert.equal(d.activeElement, heading, String(opener)); }
  behind.disabled = true; heading.blur(); returnFocus(behind); assert.equal(d.activeElement, heading, 'the button can\'t take it now');
  behind.disabled = false; app.inert = true;
  for (const [layer, shown] of [[file, close], ['<div class="peek"><button disabled>Save</button><button>Close</button></div>'], ['<div class="modal"><button disabled>Save</button><button>Cancel</button></div>']]) {
    if (shown) d.body.append(layer); else d.body.insertAdjacentHTML('beforeend', layer);
    returnFocus(behind); assert.equal(d.activeElement, shown ?? d.body.lastElementChild.lastElementChild); d.body.lastElementChild.remove();
  }
});

test('a frame gets the focus once more after the key that closed the dialog, as Firefox gives it none before', async (t) => {
  const d = page(t).document, frame = d.querySelector('iframe'), given = [];
  frame.focus = () => given.push('focus');
  returnFocus(frame); assert.equal(given.length, 1);
  await tick(); assert.equal(given.length, 2);
});

test('a dialog leaves out controls that do not show, and Escape first ends the text being composed', (t) => {
  const w = page(t), d = w.document, form = d.createElement('div');
  form.innerHTML = '<input id="field"><button id="hidden">Cancel</button>';
  form.querySelector('#hidden').checkVisibility = () => false;
  let escapes = 0;
  const dialog = openDialog({ form, onEscape: () => escapes++ });
  d.getElementById('field').focus();
  assert(key(w, 'Tab').defaultPrevented); assert.equal(d.activeElement.id, 'field', 'the field is the only control');
  // Safari says so only by the key code, for the key that ends it.
  for (const composing of [{ isComposing: true }, { keyCode: 229 }]) d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, ...composing }));
  assert.equal(escapes, 0);
  dialog.close();
});

test('a layer goes below its anchor when it fits, above when it does not, and stays inside the view', (t) => {
  const w = page(t), d = w.document;
  Object.assign(w, { innerWidth: 400, innerHeight: 300 });
  const layer = d.createElement('div'); d.body.append(layer);
  Object.defineProperties(layer, { offsetWidth: { value: 100 }, offsetHeight: { value: 50 } });
  const box = (left, top) => ({ left, top, right: left + 40, bottom: top + 20, width: 40 });
  assert.deepEqual(placeNear(box(20, 30), layer), { left: 20, top: 56 });
  assert.deepEqual(placeNear(box(20, 230), layer), { left: 20, top: 174 });
  assert.deepEqual(placeNear(box(390, 30), layer, { align: 'end', gap: 4 }), { left: 292, top: 54 });
  assert.deepEqual(placeNear(box(100, 30), layer, { align: 'center' }), { left: 70, top: 56 });
  assert.deepEqual(placeNear(box(-50, 30), layer), { left: 8, top: 56 });
});
