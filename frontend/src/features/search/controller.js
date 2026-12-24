// @ts-check

/**
 * Search: a window over any page that finds tasks and epics in every project
 * someone can open, and Knowledge of the project on screen. ⌘K or Ctrl+K and
 * the icon beside the brand open it. results.js says what it shows.
 */

import { ICONS } from '../../app/icons.js';
import { commandKey, onApple, onTouch } from '../../app/keys.js';
import { openDialog } from '../../app/layers.js';
import { UIMotion } from '../../app/motion.js';
import { patchInPlace } from '../../app/rows.js';
import { setTrustedHTML } from '../../app/trusted-types.js';
import { searchable, words } from '../../data/matching.js';
import {
  FIRST_ROWS, MORE_ROWS, countOf, emptyHtml, failedHtml, groupsHtml, knowledgeFailedHtml, knowledgeGroups,
  waitingHtml, workGroups,
} from './results.js';

/**
 * @typedef {{
 *   app:import('../../data/contracts.js').LegacyApp,
 *   bridge:{followLink:(address:string)=>unknown},
 *   runtime:ReturnType<typeof import('../../app/runtime-hooks.js').createRuntimeHooks>,
 * }} Context
 */

/** The pause in typing that a search waits for, and how long an answer may take before the window shows that it waits. */
const SEARCH_DELAY_MS = 120, WAITING_DELAY_MS = 200;

/** @param {Context} context */
export function installSearch(context) {
  const { app, runtime } = context;
  /** Closes the window, while it shows. @type {(()=>void)|null} */
  let close = null;
  const signedIn = () => !!runtime.data.session && !runtime.data.session.temporary;

  app.openSearch = () => {
    // A form, a question or a file keeps the screen until it is closed.
    if (close || !signedIn() || app.context().modal || document.getElementById('app')?.inert) return;
    close = openWindow(context, () => { close = null; });
  };

  window.addEventListener('keydown', (event) => {
    // On Apple devices Ctrl+K deletes the rest of a line, so only Command opens Search there.
    if (!commandKey(event, 'k') || event.metaKey !== onApple || event.ctrlKey === onApple || !signedIn()) return;
    event.preventDefault();
    if (event.repeat || event.isComposing) return;
    if (close) close(); else app.openSearch();
  }, true);
}

/**
 * Show the window, and return what closes it. Escape, a press beside it, a
 * result, another page and the end of the session close it too.
 * @param {Context} context @param {()=>void} onClose
 */
function openWindow({ app, bridge, runtime }, onClose) {
  let { projectId } = app.context();
  const narrow = () => innerWidth <= 600;
  // With a finger no row is selected before a tap, so Enter only puts the on-screen keyboard away.
  const touch = onTouch();
  const form = document.createElement('div');
  form.className = 'search-dialog';
  for (const [name, value] of Object.entries({ role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Search' })) form.setAttribute(name, value);
  setTrustedHTML(form, `<div class="search-field">${ICONS.search}<input type="search" role="combobox" aria-label="Search" aria-autocomplete="list" aria-expanded="false" aria-controls="search-options" placeholder="${narrow() ? 'Tasks, epics, knowledge' : 'Search tasks, epics and knowledge'}" enterkeyhint="search" maxlength="200" autocomplete="off" autocapitalize="none" spellcheck="false"><button type="button" class="btn quiet" data-search-cancel>Cancel</button></div>
    <p class="sr-only" role="status"></p><div class="search-results" hidden></div>`);
  const input = /** @type {HTMLInputElement} */ (form.querySelector('input'));
  const list = /** @type {HTMLElement} */ (form.querySelector('.search-results'));
  const status = /** @type {HTMLElement} */ (form.querySelector('[role="status"]'));

  /** What is typed, and the query that the rows answer. */
  let query = '', answered = '';
  /** The last answer about tasks and epics, or null after a failure. @type {import('./results.js').Work|null|undefined} */
  let work;
  /** The last answer from Knowledge, or null after a failure. One that takes a while says so. @type {import('./results.js').Knowledge|'waiting'|null|undefined} */
  let knowledge;
  /** Whether an answer about what is typed is still on its way. */
  let searching = false;
  /** The row that Enter opens, and whether someone chose it. @type {HTMLElement|null} */
  let selected = null;
  let chosen = false;
  /** Enter, pressed before the results came. @type {{newTab:boolean}|null} */
  let entered = null;
  let requests = new AbortController(), searchTimer = 0, waitingTimer = 0;

  // ---------- rows ----------

  /** The rows to choose from, which leaves out those that answer an older query beside newer ones. */
  const options = () => /** @type {HTMLElement[]} */ ([...list.querySelectorAll('[role="group"]:not([inert]) [role="option"]')]);

  function select(/** @type {HTMLElement|null} */ option) {
    selected?.setAttribute('aria-selected', 'false');
    selected = option;
    selected?.setAttribute('aria-selected', 'true');
    if (selected) input.setAttribute('aria-activedescendant', selected.id);
    else input.removeAttribute('aria-activedescendant');
  }

  /**
   * Show `html` as the results. A row that someone chose stays selected, and
   * the first new row takes the place of the one that showed more.
   */
  function show(/** @type {string} */ html) {
    clearTimeout(waitingTimer);
    const kept = chosen ? selected : null, address = kept?.getAttribute('href'), place = kept ? options().indexOf(kept) : -1;
    const next = /** @type {HTMLElement} */ (list.cloneNode());
    setTrustedHTML(next, html); next.hidden = !html; next.removeAttribute('aria-busy');
    // Rows of the same results keep their elements, so a click that has begun on one counts.
    if (answered !== query) list.replaceChildren();
    patchInPlace(list, next);
    const rows = options(), same = address ? rows.find((row) => row.getAttribute('href') === address) : rows[place];
    input.setAttribute('aria-expanded', String(rows.length > 0));
    select(same ?? (touch ? null : rows[0]) ?? null);
  }

  /** Draw the answers, and return their groups. */
  function draw() {
    const page = { projectId, projects: runtime.data.projects, query, lead: narrow() ? 12 : 30 };
    const groups = work ? [...workGroups(work, page), ...knowledgeGroups(knowledge, page)] : [];
    const html = groupsHtml(groups) + (knowledge === null ? knowledgeFailedHtml(page) : '');
    show(!work ? failedHtml : html || emptyHtml(query));
    return groups;
  }

  // ---------- searching ----------

  /** An answer of the server, or null when none came. */
  const ask = (/** @type {string} */ path, /** @type {Record<string,string>} */ parameters) =>
    runtime.api.request(`${path}?${new URLSearchParams(parameters)}`, { signal: requests.signal }).catch(() => null);
  const askWork = (/** @type {Record<string,string>} */ parameters) => ask('/api/search', { query, ...projectId && { projectId }, ...parameters });

  /** Run `say` when nothing new shows for a while. */
  function whenSlow(say = () => { if (list.hidden) show(waitingHtml); else list.setAttribute('aria-busy', 'true'); }) {
    clearTimeout(waitingTimer);
    waitingTimer = window.setTimeout(say, WAITING_DELAY_MS);
  }

  async function search() {
    clearTimeout(searchTimer); searchTimer = 0;
    requests.abort(); requests = new AbortController(); searching = true;
    // The project that someone switched to may have come under the window.
    ({ projectId } = app.context());
    const { signal } = requests;
    const answers = [
      askWork({ limit: String(FIRST_ROWS) }),
      projectId ? ask(`/api/projects/${encodeURIComponent(projectId)}/knowledge/search`, { q: query }) : undefined,
    ];
    whenSlow();
    const foundWork = await answers[0];
    if (signal.aborted) return;
    work = foundWork;
    // With no task or epic, the old rows stay until Knowledge answers too, or takes a while.
    if (!work || Object.values(work).some((group) => group?.items.length)) answer();
    // Enter may have opened the first result just now.
    if (signal.aborted) return;
    if (work && projectId) whenSlow(() => { knowledge = 'waiting'; answer(); });
    const foundKnowledge = await answers[1];
    if (signal.aborted) return;
    knowledge = foundKnowledge && { ...foundKnowledge, query, shown: FIRST_ROWS };
    const groups = answer();
    searching = false; entered = null;
    status.textContent = work ? `${countOf(groups)}${knowledge === null ? '. Couldn’t search Knowledge' : ''}` : 'Search is unavailable';
  }

  /** Draw the results of what is typed, and open the first one if Enter already asked for it. */
  function answer() {
    const groups = draw(), early = entered;
    answered = query;
    if (early && selected) { entered = null; open(selected, early.newTab); }
    return groups;
  }

  /** Show the rest of a group in place, or the next rows of a long one. */
  async function showMore(/** @type {string} */ id) {
    // The rows on screen may still answer an older query.
    if (answered !== query) return;
    chosen = true; status.textContent = '';
    if (id === 'knowledge') { /** @type {import('./results.js').Knowledge} */ (knowledge).shown += MORE_ROWS; draw(); return; }
    const group = work[/** @type {import('./results.js').WorkGroupId} */ (id)], { signal } = requests;
    whenSlow();
    const more = (await askWork({ cursor: group.nextCursor, limit: String(MORE_ROWS) }))?.[id];
    if (signal.aborted) return;
    group.failed = !more;
    if (!more) status.textContent = 'Couldn’t load more';
    if (more) {
      // A change made meanwhile can move a result to the next rows.
      const known = new Set(group.items.map((hit) => hit.id));
      Object.assign(group, more, {
        words: [...new Set([...group.words, ...more.words])],
        items: [...group.items, ...more.items.filter((/** @type {import('./results.js').Hit} */ hit) => !known.has(hit.id))],
      });
    }
    draw();
  }

  function open(/** @type {HTMLElement} */ option, newTab = false) {
    const address = option.getAttribute('href');
    if (!address) void showMore(String(option.dataset.searchMore));
    else if (newTab) window.open(address, '_blank', 'noopener');
    // A dialog that came under the window, such as one with a one-time password, shows first.
    else { closeWindow(); if (!app.context().modal) void bridge.followLink(address); }
  }

  // ---------- events ----------

  input.addEventListener('input', () => {
    const text = input.value.trim();
    if (text === query) return;
    query = text; chosen = false; entered = null; searching = false;
    requests.abort(); clearTimeout(searchTimer); searchTimer = 0;
    if (searchable(words(query))) { searchTimer = window.setTimeout(search, SEARCH_DELAY_MS); return; }
    work = knowledge = undefined; status.textContent = '';
    show('');
  });

  input.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (event.repeat) return;
      const newTab = event.metaKey || event.ctrlKey;
      if (selected && (chosen || answered === query)) { open(selected, newTab); return; }
      if (touch) { input.blur(); return; }
      // No need to wait for a pause in typing any more, and after a failure this tries again.
      const now = !!searchTimer || work === null;
      if (now || searching) entered = { newTab };
      if (now) void search();
      return;
    }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0, rows = options();
    if (!step || !rows.length || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    chosen = true;
    // From the last row to the first, and back.
    select(rows.at(selected ? (rows.indexOf(selected) + step) % rows.length : Math.min(step, 0)) ?? null);
    selected?.scrollIntoView({ block: 'nearest' });
  });

  list.addEventListener('mousemove', (event) => {
    // Rows that scroll under a pointer at rest don't take the selection.
    if (!event.movementX && !event.movementY) return;
    const option = /** @type {HTMLElement|null} */ (/** @type {Element} */ (event.target).closest('[role="option"]'));
    if (option && option !== selected) { chosen = true; select(option); }
  });
  // Focus stays in the field whatever is pressed. The list of results itself is pressed only by its scrollbar.
  form.addEventListener('mousedown', (event) => { if (event.target !== input && !/** @type {Element} */ (event.target).matches('[role="listbox"]')) event.preventDefault(); });
  // The on-screen keyboard covers results that someone scrolls to.
  list.addEventListener('touchmove', () => input.blur(), { passive: true });

  const listeners = new AbortController(), { signal } = listeners;
  // First of all: the page's own listeners would take a result for a link on the page.
  window.addEventListener('click', (event) => {
    const target = /** @type {Element} */ (event.target);
    if (!dialog.layer.contains(target)) return;
    event.stopPropagation();
    if (target.matches('.scrim') || target.closest('[data-search-cancel]')) { closeWindow(); return; }
    if (target.closest('[data-search-retry]')) { input.focus(); void search(); return; }
    const option = /** @type {HTMLElement|null} */ (target.closest('[role="option"]'));
    // With one of these keys the browser opens the result beside the page.
    if (!option || option.matches('a') && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
    event.preventDefault();
    open(option);
  }, { capture: true, signal });
  window.addEventListener('popstate', closeWindow, { signal });
  const unsubscribe = runtime.subscribe((/** @type {{type:string}} */ change) => { if (change.type === 'auth') closeWindow(); });

  function closeWindow() {
    listeners.abort(); unsubscribe();
    requests.abort(); clearTimeout(searchTimer); clearTimeout(waitingTimer);
    UIMotion.exit(dialog.layer.querySelector('.scrim')); UIMotion.exit(form, { keepClasses: true });
    dialog.close();
    onClose();
    returnFocus();
  }

  const returnFocus = app.makeWay();
  const dialog = openDialog({
    form, className: 'confirmation-layer search-layer', onEscape: closeWindow,
    inert: /** @type {HTMLElement[]} */ ([...document.querySelectorAll('#app, #toast-region .toast-stack')]),
  });
  UIMotion.enter(form);
  input.focus();
  return closeWindow;
}
