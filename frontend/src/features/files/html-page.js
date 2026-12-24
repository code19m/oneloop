// @ts-check

/**
 * An uploaded HTML page: the frame that shows it, and what the page asks of
 * the app. Its scripts run in an origin of their own and without a network, so
 * they reach neither the app nor another site. The script that the server adds
 * to the page, views/html-preview.js, tells the app when the page starts and
 * when it leaves its frame, and asks it to open the page's links and to close
 * the file. The page can say the same by itself, so the app checks each
 * message. This module loads with the first page that shows.
 */

import { linkAddress } from '../../app/address.js';
import { openDialog } from '../../app/layers.js';
import { displayText, escapeHtml } from '../../app/markup.js';
import { setTrustedHTML } from '../../app/trusted-types.js';

/** The question about a link shows the whole address, so a longer one doesn't open. */
const MAX_ASKED_LENGTH = 500;
/** How long the question shows before Open takes a press. */
const READING_MS = 500;
/** How long after a link the app answers no other: Safari lets one press open any number of tabs for five seconds. */
const LINK_PAUSE_MS = 1000;
/** A page that leaves its frame this soon after it loaded was never meant to stay. */
const STAY_MS = 500;
/** Links to a file, which go to the file in the app. */
const FILE_LINK = /^\/api\/(?:attachments\/[^/]+|projects\/[^/]+\/knowledge)\/preview\/html$/;
/** The page whose question about a link shows, and what takes the question away. @type {{frame:Element,close:()=>void}|null} */
let question = null;
/** When the app last answered a link. */
let answeredAt = -Infinity;

/**
 * What a page needs from the view that shows it: whether it takes the keys as
 * it starts, what Escape in it does, where to say why an address didn't open,
 * how to show it again after it left its frame, and how to say that it can't
 * show.
 * @typedef {{takesFocus?:()=>boolean,onEscape?:()=>void,notify:(text:string)=>void,restart:()=>void,unavailable:()=>void}} PageView
 */

/**
 * Show the page of the HTML `file` in `view`, beside a note that goes once the
 * page starts. A `reload` gets a new copy from the server.
 * @param {Element} view @param {{name:string,htmlPreviewUrl:string}} file @param {PageView} app
 */
export function showPage(view, file, app, reload = false) {
  const note = /** @type {HTMLElement} */ (view.querySelector('[role=status]')), frame = document.createElement('iframe'), url = new URL(file.htmlPreviewUrl, location.href);
  frame.className = 'html-preview'; frame.title = `${displayText(file.name)} preview`; frame.tabIndex = 0;
  // The policy that the server sends with the page says the same.
  frame.setAttribute('sandbox', 'allow-scripts allow-forms');
  frame.setAttribute('allow', 'clipboard-write *');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  /** The addresses written in the file. Until the server has listed them, every link to another site asks first. @type {Set<string>} */
  let written = new Set();
  let loadedAt = Infinity, started = false;
  fetch(url.href.replace('/preview/html', '/preview/links'), { credentials: 'same-origin', redirect: 'error', headers: { 'X-Oneloop-Background': '1' } })
    // Without a server, the frame would show the browser's own error, or nothing.
    .then(async (response) => { if (response.ok) written = new Set((await response.json()).links); }, () => { if (frame.isConnected && !started) app.unavailable(); })
    .catch(() => {});

  frame.addEventListener('load', () => { loadedAt = performance.now(); note.remove(); }, { once: true });
  const leave = () => {
    if (question?.frame === frame) question.close();
    // The page's own request has no session, so its frame shows an error or
    // nothing. One that leaves as it opens would come back without end.
    if (performance.now() - loadedAt >= STAY_MS) app.restart();
    else setTrustedHTML(view, '<p class="preview-unavailable">This page goes to another address as it opens. Use Source or download the file.</p>');
  };
  /** @param {MessageEvent} event */
  const answer = (event) => {
    if (!frame.isConnected) return;
    if (event.data?.oneloop === 'left') leave();
    else if (event.data?.oneloop === 'escape') app.onEscape?.();
    else if (event.data?.oneloop === 'open' && mayAnswer() && pressedInPage(event)) { answeredAt = performance.now(); followLink(event.data.address, written, frame, app.notify); }
  };
  /** The page's first message brings the port for all others. @param {MessageEvent} event */
  const start = ({ source, ports: [port] }) => {
    if (!frame.isConnected) { window.removeEventListener('message', start); document.removeEventListener('securitypolicyviolation', refused); return; }
    if (source !== frame.contentWindow || !port) return;
    port.onmessage = answer;
    started = true;
    note.remove();
    if (app.takesFocus?.()) frame.focus({ preventScroll: true });
  };
  /** A page went to another address by itself, which the browser refused without a word. @param {SecurityPolicyViolationEvent} event */
  const refused = (event) => {
    if (!frame.isConnected || event.effectiveDirective !== 'frame-src' || performance.now() - loadedAt < STAY_MS || navigator.userActivation?.isActive === false || !mayAnswer()) return;
    answeredAt = performance.now();
    app.notify('A preview can’t go to another address. Download the page and open it to do that.');
  };
  window.addEventListener('message', start);
  document.addEventListener('securitypolicyviolation', refused);
  if (reload) url.searchParams.set('reload', '1');
  frame.src = url.href;
  view.append(frame);
}

/** Whether the app may answer a page now: one press gets one answer, and none behind the tab that it opened. */
const mayAnswer = () => !question && document.visibilityState === 'visible' && performance.now() - answeredAt >= LINK_PAUSE_MS;

/**
 * Whether someone just pressed something in the page that sent `event`. Chrome
 * and Edge vouch for it. Other browsers only tell of a press in this tab, so
 * there the page says where it was.
 * @param {MessageEvent & {userActivation?:{isActive:boolean}|null}} event
 */
const pressedInPage = (event) => 'userActivation' in event ? !!event.userActivation?.isActive
  : navigator.userActivation?.isActive !== false && event.data.pressed !== false;

/** @param {string} address @param {Set<string>} written @param {HTMLElement} frame @param {(text:string)=>void} notify */
function followLink(address, written, frame, notify) {
  const toFile = () => notify('This link leads to another file, so it didn’t open.');
  // A link from the root can lead to a page of this oneloop, as on its pages.
  const rooted = String(address).startsWith('/');
  let url;
  try { url = new URL(address, rooted ? location.origin : undefined); } catch { toFile(); return; }
  if (/^(?:blob|data):$/.test(url.protocol)) { notify('A preview can’t save files. Download the page and open it to do that.'); return; }
  if (!/^https?:$/.test(url.protocol)) { notify('This link doesn’t lead to a website, so it didn’t open.'); return; }
  const own = linkAddress(url.href);
  // An address in the file was there before anyone typed into the page, and
  // the app's own pages tell no one else. Any other can carry what was typed.
  if (own) openTab(`/${own}`);
  else if (url.origin === location.origin && FILE_LINK.test(url.pathname) || written.has(url.href)) openTab(url.href);
  else if (rooted && url.origin === location.origin) toFile();
  else if (readable(url).length > MAX_ASKED_LENGTH) notify('This link is too long to check, so it didn’t open.');
  else askToOpen(url, frame);
}

/** @param {string} address */
const openTab = (address) => { window.open(address, '_blank', 'noopener,noreferrer'); };

/** An address with its letters as people write them. Spaces, and what doesn't show or moves other letters, stay encoded. @param {URL} url */
function readable({ href }) {
  try { return decodeURI(href).replace(/[\p{C}\p{Z}\p{M}]/gu, encodeURIComponent); } catch { return href; }
}

/** Show an address that a script in the page of `frame` made, and open it only if the reader says so. @param {URL} url @param {HTMLElement} frame */
function askToOpen(url, frame) {
  const form = document.createElement('form'), shown = performance.now();
  form.className = 'confirm-dialog'; form.noValidate = true;
  for (const [name, value] of Object.entries({ role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'link-question-title', 'aria-describedby': 'link-question-address link-question-reason' })) form.setAttribute(name, value);
  setTrustedHTML(form, `<h2 id="link-question-title">Open ${escapeHtml(url.host)}?</h2><p id="link-question-address" class="confirm-address">${escapeHtml(readable(url))}</p><p id="link-question-reason">A script made this address. It can contain what you typed.</p>
    <div class="modal-actions"><button type="button" class="btn quiet" data-link-cancel>Cancel</button><button type="button" class="btn primary" data-link-open>Open</button></div>`);
  const close = () => { gone.disconnect(); question = null; answeredAt = performance.now(); dialog.close(); };
  // Firefox gives a frame no keys while it handles one, such as the Escape that closes the question.
  const answer = () => { close(); queueMicrotask(() => frame.focus({ preventScroll: true })); };
  const behind = /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#app,.file-overlay,.toast-stack'));
  const dialog = openDialog({ form, inert: [...behind], onEscape: answer });
  question = { frame, close };
  // The question goes with its page, whatever takes that away.
  const gone = new MutationObserver(() => { if (!frame.isConnected) close(); });
  gone.observe(document.body, { childList: true, subtree: true });
  const cancel = /** @type {HTMLButtonElement} */ (form.querySelector('[data-link-cancel]')), open = /** @type {HTMLButtonElement} */ (form.querySelector('[data-link-open]'));
  // The second press of a double click on the page lands here before anyone
  // could read the address, so a press counts from when it started.
  let pressed = 0;
  open.onpointerdown = open.onkeydown = () => { pressed = performance.now(); };
  open.onclick = () => {
    if ((pressed || performance.now()) - shown < READING_MS) { pressed = 0; return; }
    answer(); openTab(url.href);
  };
  cancel.onclick = answer;
  cancel.focus({ preventScroll: true });
}
