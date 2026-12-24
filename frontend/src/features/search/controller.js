// @ts-check

/**
 * Search: a window over any page that finds tasks and epics in every project
 * someone can open, and Knowledge of the project on screen. ⌘K or Ctrl+K and
 * the icon beside the brand open it. results.js says what it shows.
 */

import { ICONS } from '../../app/icons.js';
import { commandKey, onApple } from '../../app/keys.js';
import { openDialog } from '../../app/layers.js';
import { UIMotion } from '../../app/motion.js';
import { patchInPlace } from '../../app/rows.js';
import { setTrustedHTML } from '../../app/trusted-types.js';
import {
  FIRST_ROWS, MORE_ROWS, emptyHtml, failedHtml, groupsHtml, isSearchable, knowledgeFailedHtml, knowledgeGroups,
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
  const { projectId } = app.context();
  const lead = innerWidth <= 600 ? 20 : 40;
  // With a finger no row is selected before a tap, so Enter only puts the on-screen keyboard away.
  const touch = matchMedia('(hover: none)').matches;
  const form = document.createElement('div');
  form.className = 'search-dialog';
  for (const [name, value] of Object.entries({ role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Search' })) form.setAttribute(name, value);
  setTrustedHTML(form, `<div class="search-field">${ICONS.search}<input type="search" role="combobox" aria-label="Search" aria-autocomplete="list" aria-expanded="false" aria-controls="search-options" placeholder="Search tasks, epics and knowledge" enterkeyhint="search" maxlength="200" autocomplete="off" autocapitalize="none" spellcheck="false"><button type="button" class="btn quiet" data-search-cancel>Cancel</button></div>
    <p class="sr-only" role="status"></p><div class="search-results" hidden></div>`);
  const input = /** @type {HTMLInputElement} */ (form.querySelector('input'));
  const list = /** @type {HTMLElement} */ (form.querySelector('.search-results'));
  const status = /** @type {HTMLElement} */ (form.querySelector('[role="status"]'));

  /** What is typed, and the query that the rows answer. */
  let query = '', answered = '';
  /** The last answer about tasks and epics, or null after a failure. @type {import('./results.js').Work|null|undefined} */
  let work;
  /** The last answer from Knowledge, or null after a failure. @type {import('./results.js').Knowledge|null|undefined} */
  let knowledge;
  /** The row that Enter opens, and whether someone chose it. @type {HTMLElement|null} */
  let selected = null;
  let chosen = false;
  /** Enter, pressed before the results came. @type {{newTab:boolean}|null} */
  let entered = null;
  let requests = new AbortController(), searchTimer = 0, waitingTimer = 0;

  // ---------- rows ----------

  const options = () => /** @type {HTMLElement[]} */ ([...list.querySelectorAll('[role="option"]')]);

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

  /** Draw the answers, and return how many results they have. */
  function draw() {
    const page = { projectId, projects: runtime.data.projects, lead };
    const groups = work ? [...workGroups(work, page), ...knowledge ? knowledgeGroups(knowledge, page) : []] : [];
    const html = groupsHtml(groups) + (knowledge === null ? knowledgeFailedHtml(page) : '');
    show(!work ? failedHtml : html || emptyHtml(query));
    return groups.reduce((sum, group) => sum + group.total, 0);
  }

  // ---------- searching ----------

  /** An answer of the server, or null when none came. */
  const ask = (/** @type {string} */ path, /** @type {Record<string,string>} */ parameters) =>
    runtime.api.request(`${path}?${new URLSearchParams(parameters)}`, { signal: requests.signal }).catch(() => null);
  const askWork = (/** @type {Record<string,string>} */ parameters) => ask('/api/search', { query, ...projectId && { projectId }, ...parameters });

  /** When an answer takes a while, say that it is on its way. */
  function wait() {
    clearTimeout(waitingTimer);
    waitingTimer = window.setTimeout(() => {
      if (list.hidden) show(waitingHtml); else list.setAttribute('aria-busy', 'true');
    }, WAITING_DELAY_MS);
  }

  async function search() {
    clearTimeout(searchTimer); searchTimer = 0;
    requests.abort(); requests = new AbortController();
    const { signal } = requests;
    const answers = [
      askWork({ limit: String(FIRST_ROWS) }),
      projectId && ask(`/api/projects/${encodeURIComponent(projectId)}/knowledge/search`, { q: query }),
    ];
    wait();
    const foundWork = await answers[0];
    if (signal.aborted) return;
    work = foundWork;
    // With no task or epic, the old rows stay until Knowledge answers too.
    if (!work || Object.values(work).some((group) => group?.items.length)) { answer(); list.scrollTop = 0; }
    const foundKnowledge = await answers[1];
    if (signal.aborted) return;
    knowledge = foundKnowledge && { ...foundKnowledge, query, shown: FIRST_ROWS };
    const count = answer();
    status.textContent = !work ? 'Search is unavailable' : `${count || 'No'} ${count === 1 ? 'result' : 'results'}${knowledge === null ? '. Couldn’t search Knowledge' : ''}`;
  }

  /** Draw the results of what is typed, and open the first one if Enter already asked for it. */
  function answer() {
    const count = draw();
    answered = query;
    const early = entered;
    entered = null;
    if (early && selected) open(selected, early.newTab);
    return count;
  }

  /** Show the rest of a group in place, or the next rows of a long one. */
  async function showMore(/** @type {string} */ id) {
    chosen = true;
    if (id === 'knowledge') { knowledge.shown += MORE_ROWS; draw(); return; }
    const group = work[/** @type {import('./results.js').WorkGroupId} */ (id)], { signal } = requests;
    wait();
    const more = (await askWork({ cursor: group.nextCursor, limit: String(MORE_ROWS) }))?.[id];
    if (signal.aborted) return;
    group.failed = !more;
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
    else { closeWindow(); void bridge.followLink(address); }
  }

  // ---------- events ----------

  input.addEventListener('input', () => {
    const text = input.value.trim();
    if (text === query) return;
    query = text; chosen = false; entered = null;
    requests.abort(); clearTimeout(searchTimer); searchTimer = 0;
    if (isSearchable(query)) { searchTimer = window.setTimeout(search, SEARCH_DELAY_MS); return; }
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
      entered = { newTab };
      // No need to wait for a pause in typing any more, and after a failure this tries again.
      if (searchTimer || work === null) void search();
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
  // Focus stays in the field whatever is pressed. The list itself is pressed only by its scrollbar.
  form.addEventListener('mousedown', (event) => { if (event.target !== input && event.target !== list) event.preventDefault(); });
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
    if (!option || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    open(option);
  }, { capture: true, signal });
  window.addEventListener('popstate', closeWindow, { signal });
  window.addEventListener('hashchange', closeWindow, { signal });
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
