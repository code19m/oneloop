// @ts-check

/**
 * An uploaded HTML page: the frame that shows it, and what the page asks of
 * the app. Its scripts run in an origin of their own and without a network, so
 * they reach neither the app nor another site. The script that the server adds
 * to the page, views/html-preview.js, asks the app to open the page's links
 * and to close the file. The page can ask the same by itself, so the app
 * checks each request.
 */

import { openDialog } from '../../app/layers.js';
import { displayText, escapeHtml } from '../../app/markup.js';
import { setTrustedHTML } from '../../app/trusted-types.js';

/** The addresses written in the file of each frame, once the server has listed them. @type {WeakMap<Element,Set<string>>} */
const written = new WeakMap();
/** The question about a link shows the whole address, so a longer one doesn't open. */
const MAX_ASKED_LENGTH = 500;
/** How long the question shows before Open takes a press. */
const READING_MS = 500;
/** How long after a link the app answers no other: Safari lets one press open any number of tabs for five seconds. */
const LINK_PAUSE_MS = 1000;
/** Links to a file, which go to the file in the app. */
const FILE_LINK = /^\/api\/(?:attachments\/[^/]+|projects\/[^/]+\/knowledge)\/preview\/html$/;
/** Closes the question about a link, while one shows. @type {(()=>void)|null} */
let closeQuestion = null;
/** When the app last opened a link or closed the question about one. */
let answeredAt = -Infinity;

/**
 * The frame that shows the HTML `file`. A `reload` gets a new copy.
 * @param {{name:string,htmlPreviewUrl:string}} file
 */
export function htmlFrame(file, reload = false) {
  const frame = document.createElement('iframe'), url = new URL(file.htmlPreviewUrl, location.href);
  frame.className = 'html-preview'; frame.title = `${displayText(file.name)} preview`; frame.tabIndex = 0;
  // The policy that the server sends with the page says the same.
  frame.setAttribute('sandbox', 'allow-scripts allow-forms');
  frame.setAttribute('allow', 'clipboard-write *');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  fetch(url.href.replace('/preview/html', '/preview/links'), { credentials: 'same-origin', redirect: 'error', headers: { 'X-Oneloop-Background': '1' } })
    .then(async (response) => { if (response.ok) written.set(frame, new Set((await response.json()).links)); })
    // Without the list, every link asks first.
    .catch(() => {});
  if (reload) url.searchParams.set('reload', '1');
  frame.src = url.href;
  return frame;
}

/**
 * Answer the HTML pages that `doc` shows: open the links someone follows in
 * them, and tell `onEscape` which frame Escape was pressed in. `notify` says
 * why a link didn't open.
 * @param {Document} doc
 * @param {{onEscape:(frame:HTMLIFrameElement)=>void,notify:(text:string)=>void}} app
 */
export function installHtmlPages(doc, { onEscape, notify }) {
  const view = doc.defaultView;
  view.addEventListener('message', ({ source, data }) => {
    const frame = [.../** @type {NodeListOf<HTMLIFrameElement>} */ (doc.querySelectorAll('iframe.html-preview'))].find((item) => item.contentWindow === source);
    if (!frame) return;
    if (data?.oneloop === 'escape') onEscape(frame);
    else if (data?.oneloop === 'open' && mayOpen(doc)) followLink(frame, data.address, notify);
  });
}

/** Whether a page may open a link now: right after a press, which opens one, and not behind the tab that it opened. @param {Document} doc */
const mayOpen = (doc) => !closeQuestion && doc.visibilityState === 'visible' && doc.defaultView.navigator.userActivation?.isActive !== false && performance.now() - answeredAt >= LINK_PAUSE_MS;

/** @param {HTMLIFrameElement} frame @param {string} address @param {(text:string)=>void} notify */
function followLink(frame, address, notify) {
  let url;
  try { url = new URL(address); } catch { notify('Relative links need the original project files.'); return; }
  if (!/^https?:$/.test(url.protocol)) return;
  const ownPage = url.origin === location.origin && (url.pathname === '/' && !url.search && url.hash.startsWith('#/') || FILE_LINK.test(url.pathname));
  // An address in the file was there before anyone typed into the page, and
  // the app's own pages tell no one else. Any other can carry what was typed.
  if (ownPage || written.get(frame)?.has(url.href)) openTab(url);
  else if (url.href.length > MAX_ASKED_LENGTH) notify('This link is too long to check, so it didn’t open.');
  else askToOpen(url);
}

/** @param {URL} url */
function openTab(url) { answeredAt = performance.now(); window.open(url.href, '_blank', 'noopener,noreferrer'); }

/** Take the question about a link away, as when its page goes. */
export function closeLinkQuestion() { closeQuestion?.(); }

/** Show an address that a script made, and open it only if the reader says so. @param {URL} url */
function askToOpen(url) {
  const back = /** @type {HTMLElement|null} */ (document.activeElement), form = document.createElement('form'), shown = performance.now();
  form.className = 'confirm-dialog'; form.noValidate = true;
  for (const [name, value] of Object.entries({ role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'link-question-title', 'aria-describedby': 'link-question-address link-question-reason' })) form.setAttribute(name, value);
  setTrustedHTML(form, `<h2 id="link-question-title">Open ${escapeHtml(url.host)}?</h2><p id="link-question-address" class="confirm-address">${escapeHtml(url.href)}</p><p id="link-question-reason">A script made this address. It can contain what you typed.</p>
    <div class="modal-actions"><button type="button" class="btn quiet" data-link-cancel>Cancel</button><button type="button" class="btn primary" data-link-open>Open</button></div>`);
  const behind = /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#app,.file-overlay,.toast-stack'));
  const answer = () => { closeLinkQuestion(); if (back) focusPage(back); };
  const dialog = openDialog({ form, inert: [...behind], onEscape: answer });
  closeQuestion = () => { closeQuestion = null; answeredAt = performance.now(); dialog.close(); };
  const cancel = /** @type {HTMLButtonElement} */ (form.querySelector('[data-link-cancel]')), open = /** @type {HTMLButtonElement} */ (form.querySelector('[data-link-open]'));
  // The second press of a double click on the page lands here before anyone
  // could read the address, so a press counts from when it started.
  let pressed = 0;
  open.onpointerdown = open.onkeydown = () => { pressed = performance.now(); };
  open.onclick = () => {
    if ((pressed || performance.now()) - shown < READING_MS) { pressed = 0; return; }
    answer(); openTab(url);
  };
  cancel.onclick = answer;
  cancel.focus();
}

/** Give a page the keys. Firefox refuses that while it handles a key, such as the Escape that closed a question. @param {HTMLElement} frame */
export function focusPage(frame) { queueMicrotask(() => frame.focus({ preventScroll: true })); }
