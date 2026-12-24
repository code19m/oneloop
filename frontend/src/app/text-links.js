// @ts-check

/**
 * Links in plain text, such as a comment. They follow the rules of Markdown's
 * in descriptions: web addresses open in a new tab, while a page of this
 * oneloop and a task's key open here.
 */

import { linkAddress } from './address.js';
import { escapeHtml as esc } from './markup.js';

/** Task keys, such as WEB-042: a project's prefix and the task's number. */
export const TASK_KEY = /\b[A-Z0-9]{2,4}-(?:\d{3}|[1-9]\d{3,})\b/g;
// A capture group makes `split` keep what it finds, at the odd places.
const TASK_KEYS = new RegExp(`(${TASK_KEY.source})`);
const WEB_ADDRESSES = /(\bhttps?:\/\/[\p{L}\p{N}][^\s<>"`]*)/iu;
/** What a sentence puts after an address, rather than the address having it. */
const PUNCTUATION = '?!.,:;…*_~\'’”»';

/** Where the web address at the start of `found` ends: before the sentence's punctuation, and before brackets it doesn't open. @param {string} found */
function addressEnd(found) {
  const count = (/** @type {string} */ mark) => found.split(mark).length - 1;
  /** @type {Record<string,number>} */
  const unopened = { ')': count(')') - count('('), ']': count(']') - count('[') };
  let end = found.length;
  for (;;) {
    const last = found[end - 1];
    if (unopened[last] > 0) unopened[last]--;
    else if (!PUNCTUATION.includes(last)) return end;
    end--;
  }
}

/** @param {string} text @param {(key:string)=>string|null} taskLink */
const linkKeys = (text, taskLink) => text.split(TASK_KEYS).map((part, index) => {
  const address = index % 2 ? taskLink(part) : null;
  return address ? `<a class="task-key-link" href="${esc(address)}">${esc(part)}</a>` : esc(part);
}).join('');

/** @param {string} url */
function linkUrl(url) {
  const address = linkAddress(url);
  return address ? `<a href="${esc(address)}">${esc(url)}</a>` : `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`;
}

/**
 * `text` as HTML, its web addresses and task keys as links.
 * @param {string} text @param {(key:string)=>string|null} taskLink the address of the task a key names, or null to leave the key text
 */
export const linkText = (text, taskLink) => text.split(WEB_ADDRESSES).map((part, index) => {
  const end = index % 2 ? addressEnd(part) : 0;
  return (end ? linkUrl(part.slice(0, end)) : '') + linkKeys(part.slice(end), taskLink);
}).join('');
