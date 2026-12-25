// @ts-check

/** Helpers for the app's HTML templates, shared by the views and the modules in src/. */

import { matchRanges } from '../data/matching.js';

const ESCAPES = /** @type {Record<string,string>} */ ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' });

/** Escape a value for a template's text or a quoted attribute. @param {unknown} value */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ESCAPES[character]);
}

/** A name from someone's file, without the direction controls that could make it read as another. @param {unknown} value */
export function displayText(value) {
  return String(value ?? '').replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
}

/**
 * `value` as HTML, with the parts of it marked that `matchRanges` finds.
 * @param {string} value @param {string[]} parts @param {{starts?:boolean}} [options]
 */
export function highlight(value, parts, options) {
  let html = '', at = 0;
  for (const { start, end } of matchRanges(value, parts, options)) {
    html += `${escapeHtml(value.slice(at, start))}<mark>${escapeHtml(value.slice(start, end))}</mark>`;
    at = end;
  }
  return html + escapeHtml(value.slice(at));
}

/**
 * The attributes that make a click on the element run `App[method](...args)`
 * through src/app/view-actions.js. `UIAction.on(type, method, ...args)` does the
 * same for another event. `UIAction.event`, `.element`, `.value` and `.checked`
 * stand for the event, the element, and the element's value and checked state.
 * @param {string} method @param {...unknown} args
 */
export function UIAction(method, ...args) { return UIAction.on('click', method, ...args); }
/** @param {string} type @param {string} method @param {...unknown} args */
UIAction.on = (type, method, ...args) => {
  const suffix = type === 'click' ? '' : `-${type}`;
  return `data-action${suffix}="${escapeHtml(method)}"${args.length ? ` data-args${suffix}="${escapeHtml(JSON.stringify(args))}"` : ''}`;
};
UIAction.event = Object.freeze({ $: 'event' });
UIAction.element = Object.freeze({ $: 'element' });
UIAction.value = Object.freeze({ $: 'value' });
UIAction.checked = Object.freeze({ $: 'checked' });
