// @ts-check

/**
 * What Search shows: the server's results as groups of rows, and their HTML.
 * controller.js fetches the results and runs the window around them.
 */

import { projectAddress, taskAddress } from '../../app/address.js';
import { ICONS } from '../../app/icons.js';
import { escapeHtml as esc, highlight } from '../../app/markup.js';
import { matchRanges, terms, words } from '../../data/matching.js';
import { statusLabel, toLegacyStatus } from '../../data/wire.js';
import { baseName, fileMark, parentPath, routeHash } from '../knowledge/model.js';

/** @typedef {{type:'task'|'epic',id:string,key:string|null,title:string,status:string,projectId:string,foundIn:'key'|'title'|'description'|'checklist'|'comment',excerpt:string|null,commentId:string|null,author:string|null}} Hit */
/** @typedef {'tasks'|'epics'|'close'} WorkGroupId */
/** @typedef {{words:string[],items:Hit[],nextCursor:string|null,total:number,failed?:boolean}} WorkGroup `failed` when its next rows didn't come */
/** @typedef {Partial<Record<WorkGroupId,WorkGroup|null>>} Work */
/** @typedef {{query:string,shown:number,files:{path:string,folder:boolean}[],documents:{path:string,hits:{heading:string,section:string|null,snippet:string}[],total:number}[],fileCount:number,hitCount:number}} Knowledge the server's answer, with the query it answers and how many rows show */
/** @typedef {{projectId:string|null,projects:{id:string,name:string}[],lead:number}} Page the project on screen, every project's name, and how many letters of an excerpt show before its first match */
/** @typedef {{href:string,html:string}} Row */
/** @typedef {{id:string,heading:string,total:number,rows:Row[],more:string}} Group its heading is HTML; `more` is what the row that shows the rest says, if any */

/** How many rows a group shows until someone asks for the rest, and how many more each time. */
export const FIRST_ROWS = 5, MORE_ROWS = 50;

/** Whether a query is long enough to search: at least two letters, or a digit. */
export const isSearchable = (/** @type {string} */ query) => {
  const text = words(query).join('');
  return [...text].length > 1 || /\p{N}/u.test(text);
};

/** An excerpt with its matches marked, from a little before the first one, so that a narrow row shows it. */
function excerptHtml(/** @type {string} */ text, /** @type {string[]} */ found, /** @type {number} */ lead, options = {}) {
  const first = matchRanges(text, found, options)[0]?.start ?? 0;
  if (first <= lead * 1.5) return highlight(text, found, options);
  const space = text.indexOf(' ', first - lead);
  return `… ${highlight(text.slice(space < 0 || space >= first ? first : space + 1), found, options)}`;
}

/**
 * A result's row. `kind` is what a screen reader hears in place of the icon.
 * @param {{href:string,icon:string,key?:string,title:string,done?:boolean,where?:string,label?:string|null,excerpt?:string,kind:string}} result `icon`, `key`, `title` and `excerpt` are HTML
 * @returns {Row}
 */
const row = ({ href, icon, key = '', title, done = false, where = '', label = '', excerpt = '', kind }) => ({
  href,
  html: [
    `<span class="search-hit-icon" aria-hidden="true">${icon}</span>`,
    `<span class="search-hit-title${done ? ' done' : ''}">${key} <b>${title}</b></span>`,
    where && `<span class="search-hit-where">${esc(where)}</span>`,
    excerpt && `<span class="search-hit-text">${label ? `<i>${esc(label)}</i> ` : ''}${excerpt}</span>`,
    `<span class="sr-only">${esc(kind)}</span>`,
  ].filter(Boolean).join(' '),
});

function workRow(/** @type {Hit} */ hit, /** @type {string[]} */ found, /** @type {Page} */ { projectId, projects, lead }) {
  const task = hit.type === 'task', starts = { starts: true };
  return row({
    href: task ? taskAddress(hit.key ?? hit.id, hit.commentId) : projectAddress('roadmap', hit.projectId, { epicId: hit.id }),
    icon: ICONS[/** @type {keyof typeof ICONS} */ (task ? `st_${toLegacyStatus(hit.status)}` : 'roadmap')],
    key: task ? `<span class="mono">${hit.foundIn === 'key' ? `<mark>${esc(hit.key)}</mark>` : esc(hit.key)}</span>` : '',
    title: highlight(hit.title, found, starts),
    done: hit.status === 'done',
    where: hit.projectId === projectId ? '' : projects.find((project) => project.id === hit.projectId)?.name,
    label: hit.foundIn === 'checklist' ? 'Checklist' : hit.author,
    excerpt: hit.excerpt ? excerptHtml(hit.excerpt, found, lead, starts) : '',
    kind: task ? statusLabel(hit.status) : 'Epic',
  });
}

/** What the row under a group's last one says, when the group has `total` rows and shows fewer. */
const moreLabel = (/** @type {number} */ shown, /** @type {number} */ total) => shown >= total ? '' : total - shown <= MORE_ROWS ? `Show all ${total}` : 'Show more';

/** The groups of tasks and epics that have results. @param {Work} work @param {Page} page @returns {Group[]} */
export function workGroups(work, page) {
  const groups = /** @type {[WorkGroupId,string][]} */ ([['tasks', 'Tasks'], ['epics', 'Epics'], ['close', 'Close matches']]);
  return groups.flatMap(([id, name]) => {
    const group = work[id];
    if (!group?.items.length) return [];
    const { items, total, nextCursor, failed } = group;
    return [{
      id, heading: `${name} <span>${total}</span>`, total,
      rows: items.map((hit) => workRow(hit, group.words, page)),
      more: !nextCursor ? '' : failed ? 'Couldn’t load more · Retry' : moreLabel(items.length, total),
    }];
  });
}

const knowledgeHeading = (/** @type {Page} */ { projectId, projects }) => `Knowledge <em>${esc(projects.find((project) => project.id === projectId)?.name)}</em>`;

/**
 * The group of Knowledge, if it has results: files and folders with the words
 * in their names, then the documents with them in their text.
 * @param {Knowledge} knowledge @param {Page} page @returns {Group[]}
 */
export function knowledgeGroups(knowledge, page) {
  const projectId = String(page.projectId), found = terms(knowledge.query);
  const named = new Set(knowledge.files.map((file) => file.path));
  const results = [
    ...knowledge.files.map(({ path, folder }) => () => row({
      href: routeHash(projectId, folder ? 'tree' : 'blob', path), icon: fileMark(path, folder),
      title: highlight(baseName(path), found), where: parentPath(path), kind: folder ? 'Folder' : 'File',
    })),
    ...knowledge.documents.filter((document) => !named.has(document.path)).map(({ path, hits: [hit] }) => () => row({
      href: routeHash(projectId, 'blob', path, hit.section ?? ''), icon: fileMark(path),
      title: esc(baseName(path)), where: parentPath(path), label: hit.heading,
      excerpt: excerptHtml(hit.snippet, found, page.lead), kind: 'File',
    })),
  ];
  if (!results.length) return [];
  // The server lists the best part of a long result and counts all of it.
  const cut = knowledge.fileCount > knowledge.files.length || knowledge.hitCount > knowledge.documents.reduce((sum, document) => sum + document.total, 0);
  const total = results.length, more = moreLabel(knowledge.shown, total);
  return [{
    id: 'knowledge', heading: `${knowledgeHeading(page)} <span>${total}${cut ? '+' : ''}</span>`, total,
    rows: results.slice(0, knowledge.shown).map((build) => build()), more: more && cut ? 'Show more' : more,
  }];
}

const groupHtml = (/** @type {string} */ id, /** @type {string} */ heading, /** @type {string} */ body, role = '') =>
  `<div class="search-group"${role && ` role="${role}" aria-labelledby="search-${id}"`}><div class="search-group-name" id="search-${id}"${role && ' role="presentation"'}>${heading}</div>${body}</div>`;

/** The groups as one list of options, numbered in order. */
export function groupsHtml(/** @type {Group[]} */ groups) {
  if (!groups.length) return '';
  let number = 0;
  const option = () => `id="search-option-${number++}" role="option" aria-selected="false"`;
  const body = groups.map((group) => groupHtml(group.id, group.heading, group.rows.map(({ href, html }) => `<a class="search-hit" ${option()} tabindex="-1" href="${esc(href)}">${html}</a>`).join('')
    + (group.more && `<div class="search-more" ${option()} data-search-more="${esc(group.id)}">${group.more}</div>`), 'group')).join('');
  return `<div id="search-options" role="listbox" aria-label="Results">${body}</div>`;
}

const RETRY = '<button type="button" class="btn" data-search-retry>Retry</button>';

/** Knowledge's group when its search failed. */
export const knowledgeFailedHtml = (/** @type {Page} */ page) => groupHtml('knowledge', knowledgeHeading(page), `<div class="search-failed">Couldn’t search Knowledge${RETRY}</div>`);

/** What shows in place of results. */
export const emptyHtml = (/** @type {string} */ query) => `<div class="search-empty">No results for “${esc(query)}”</div>`;
export const failedHtml = `<div class="search-empty">Search is unavailable${RETRY}</div>`;
export const waitingHtml = `<div class="search-group" aria-hidden="true">${[52, 70, 44].map((width) => `<div class="search-hit"><span class="skeleton"></span><span class="skeleton" style="width:${width}%"></span></div>`).join('')}</div>`;
