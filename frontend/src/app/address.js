// @ts-check

/**
 * The app's addresses. A project page names its project after the page by its
 * task prefix, as in `#/board/WEB`, and a task's page its task by its key, as
 * in `#/task/WEB-042`. The Board adds the filters that are on as a query, and
 * the Roadmap its scale and the epic whose panel is open, so a refresh, a
 * bookmark or a link shows the same view. A task's address can name one of its
 * comments or files, as in `#/task/WEB-042?file=plan.html`. Other names work
 * too, and the page puts the current one in their place: a project's or a
 * task's ID, a prefix the project had before, a file's ID, also without its
 * task as in `#/file/<ID>`, and an address without `#`, such as
 * `/task/WEB-042`.
 */

import { NO_ASSIGNEE } from '../data/board-filters.js';

/** @typedef {Required<import('../data/board-filters.js').BoardFilters>} BoardFilters */
/** @typedef {{page:string,project:string|null,taskId:string|null,commentId:string|null,file:string|null,filters:BoardFilters|null,scale:string|null,epicId:string|null}} Address */
/** @typedef {{id:string,key:string,earlierPrefixes:string[]}} NamedProject a project, whose `key` is its task prefix */

/** Pages that show one project. Knowledge's address goes on after the project. */
const PROJECT_PAGES = new Set(['board', 'roadmap', 'settings', 'knowledge']);
const OTHER_PAGES = new Set(['inbox', 'profile', 'users', 'storage']);
/** What a project page's address has before its project, and the project. */
const PROJECT_PART = new RegExp(`^(#/?(?:${[...PROJECT_PAGES].join('|')})/)[^/?]+`);
/** A task key in any letter case; a task's ID has no such form. */
const TASK_KEY = /^[a-z0-9]{2,4}-\d+$/i;
/** How a Board address names No assignee. */
const NONE = 'none';
const LAST_SWITCH = 'oneloop.project';

/** @param {string} part */
function decode(part) {
  try { return decodeURIComponent(part); } catch { return null; }
}

/** @param {string} query @returns {BoardFilters} */
function filtersIn(query) {
  const params = new URLSearchParams(query);
  const ids = (/** @type {string} */ key) => [...new Set((params.get(key) ?? '').split(',').filter(Boolean))];
  return {
    search: (params.get('search') ?? '').trim(),
    trackIds: ids('track'),
    epicIds: ids('epic'),
    assigneeIds: ids('assignee').map((id) => id === NONE ? NO_ASSIGNEE : id),
    blocked: params.get('blocked') === '1',
  };
}

/**
 * What an address shows: its page; the project of a project page as the
 * address names it (see `projectIdOf`), or null when an older address such as
 * `#/board` names none; a task page's task, by its key or ID, and the comment
 * and the file to show there, the file by its name or ID; the Board's filters;
 * and the scale and the epic a Roadmap address names, which the Roadmap
 * checks. A file's address without its task shows a task page whose task only
 * the server knows. An address that can't be read shows `notfound`.
 * @param {string} hash
 * @returns {Address}
 */
export function readAddress(hash) {
  const route = String(hash ?? '').replace(/^#\/?/, ''), path = route.split('?')[0], query = route.slice(path.length + 1);
  // No ID has a slash.
  const id = (/** @type {string|null} */ value) => value && !/[\\/]/.test(value) ? value : null;
  const params = new URLSearchParams(query), named = (/** @type {string} */ key) => id(params.get(key));
  /** @type {Address} */
  const notFound = { page: 'notfound', project: null, taskId: null, commentId: null, file: null, filters: null, scale: null, epicId: null };
  if (path.startsWith('task/')) {
    const taskId = id(decode(path.slice(5)));
    return !taskId ? notFound : { ...notFound, page: 'task', taskId: TASK_KEY.test(taskId) ? taskId.toUpperCase() : taskId, commentId: named('comment'), file: params.get('file') || null };
  }
  if (path.startsWith('file/')) {
    const file = id(decode(path.slice(5)));
    return !file ? notFound : { ...notFound, page: 'task', file };
  }
  const [page, name, ...rest] = path.split('/');
  if (!path) return { ...notFound, page: 'roadmap' };
  if (OTHER_PAGES.has(page) && name === undefined) return { ...notFound, page };
  if (!PROJECT_PAGES.has(page) || page !== 'knowledge' && rest.length) return notFound;
  const project = name ? decode(name) : null;
  if (name && project === null) return notFound;
  return {
    ...notFound, page, project,
    ...page === 'board' && { filters: filtersIn(query) },
    ...page === 'roadmap' && { scale: named('scale'), epicId: named('epic') },
  };
}

/**
 * The ID of the project that an address calls `name`: its task prefix or one
 * it had before, in any letter case, or its ID. A name that fits none of
 * `projects`, as before they load, stays as it is; the server knows them too.
 * @param {string} name @param {NamedProject[]} projects
 */
export function projectIdOf(name, projects) {
  const prefix = name.toUpperCase();
  return projects.find((project) => project.id === name || project.key === prefix || project.earlierPrefixes.includes(prefix))?.id ?? name;
}

/**
 * What an address calls project `id`: its task prefix, or its ID when it
 * isn't among `projects`.
 * @param {string} id @param {NamedProject[]} projects
 */
export const projectNameOf = (id, projects) => projects.find((project) => project.id === id)?.key ?? id;

/** The same address with its project, if it names one, called `name`. @param {string} hash @param {string} name */
export const withProject = (hash, name) => hash.replace(PROJECT_PART, (_, page) => page + encodeURIComponent(name));

/** @param {string} address @param {string[]} query */
const withQuery = (address, query) => query.length ? `${address}?${query.join('&')}` : address;

/**
 * The address of a task's page, and of one of its comments and files there.
 * @param {string} key the task's key, or its ID while the key isn't known
 * @param {{commentId?:string|null,file?:string|null}} [part] the file by its name or ID
 */
export function taskAddress(key, { commentId = null, file = null } = {}) {
  const query = [];
  if (commentId) query.push(`comment=${encodeURIComponent(commentId)}`);
  if (file) query.push(`file=${encodeURIComponent(file)}`);
  return withQuery(`#/task/${encodeURIComponent(key)}`, query);
}

/**
 * The address of a project's Board, Roadmap or Settings. The Board's adds the
 * filters that are on, each list as comma-separated IDs in a fixed order. The
 * Roadmap's adds the scale picked there, which it leaves out while it fits
 * its work, and the epic whose panel is open.
 * Knowledge builds its own (`routeHash`).
 * @param {'board'|'roadmap'|'settings'} page @param {string} project its name in addresses, from `projectNameOf`
 * @param {{filters?:import('../data/board-filters.js').BoardFilters|null,scale?:string|null,epicId?:string|null}} [shown] what the page shows
 */
export function projectAddress(page, project, { filters = null, scale = null, epicId = null } = {}) {
  const address = `#/${page}/${encodeURIComponent(project)}`, query = [];
  if (page === 'roadmap') {
    if (scale) query.push(`scale=${encodeURIComponent(scale)}`);
    if (epicId) query.push(`epic=${encodeURIComponent(epicId)}`);
  }
  if (page === 'board' && filters) {
    if (filters.search) query.push(`search=${encodeURIComponent(filters.search)}`);
    /** @type {[string,string[]|undefined][]} */
    const lists = [['track', filters.trackIds], ['epic', filters.epicIds], ['assignee', filters.assigneeIds?.map((id) => id === NO_ASSIGNEE ? NONE : id)]];
    for (const [key, ids] of lists) if (ids?.length) query.push(`${key}=${[...ids].sort().map(encodeURIComponent).join(',')}`);
    if (filters.blocked) query.push('blocked=1');
  }
  return withQuery(address, query);
}

/**
 * The address without its query and with its project's ID, whatever it calls
 * the project: it changes when someone goes to another page, but not when they
 * filter the Board, change the Roadmap's scale, open an epic there, or go to a
 * comment, a file or a Knowledge section, nor when the project's prefix changes.
 * @param {string} hash @param {NamedProject[]} projects
 */
export function pageOf(hash, projects) {
  const { project } = readAddress(hash), page = hash.split('?')[0];
  return project === null ? page : withProject(page, projectIdOf(project, projects));
}

/**
 * The page that a URL of this oneloop names, as its address after `#`, or null
 * when it names none. A page may also be named without `#`, as in
 * `/task/WEB-042`; one after `#` wins over the path.
 * @param {{pathname:string,search:string,hash:string}} url
 */
export function addressIn({ pathname, search, hash }) {
  if (hash.startsWith('#/')) return hash;
  const path = pathname.split('/').filter(Boolean).join('/');
  return !path || path === 'index.html' ? null : `#/${path}${search}`;
}

/**
 * The address that a link opens here, or null for a link elsewhere. A link to
 * a page holds its address alone or its whole URL. This oneloop's other URLs,
 * such as a file's, are no pages.
 * @param {string} href
 */
export function linkAddress(href) {
  if (href.startsWith('#/')) return href;
  let url;
  try { url = new URL(href); } catch { return null; }
  const address = url.origin === location.origin ? addressIn(url) : null;
  return address && readAddress(address).page !== 'notfound' ? address : null;
}

/**
 * The last project switch in this browser: who made it, and to which
 * project. An address that names no project opens that project again, but
 * only for the same person.
 * @param {Storage} [storage] the browser's local storage unless given
 * @returns {{userId:string,projectId:string}|null}
 */
export function lastSwitch(storage) {
  try {
    const saved = JSON.parse((storage ?? globalThis.localStorage)?.getItem(LAST_SWITCH) ?? 'null');
    return typeof saved?.userId === 'string' && typeof saved.projectId === 'string' ? { userId: saved.userId, projectId: saved.projectId } : null;
  } catch { return null; }
}

/**
 * Remember that `userId` switched to `projectId`. Null forgets their switch,
 * such as one to a project that is gone, and leaves anyone else's. Without
 * storage, as in some private windows, new tabs open the first project.
 * @param {string} userId @param {string|null} projectId @param {Storage} [storage] the browser's local storage unless given
 */
export function rememberSwitch(userId, projectId, storage) {
  try {
    const store = storage ?? globalThis.localStorage;
    if (projectId) store?.setItem(LAST_SWITCH, JSON.stringify({ userId, projectId }));
    else if (lastSwitch(store)?.userId === userId) store?.removeItem(LAST_SWITCH);
  } catch { /* The switch still holds for this tab. */ }
}
