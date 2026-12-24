import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { countOf, groupsHtml, knowledgeGroups, workGroups } from '../../../../src/features/search/results.js';

const { JSDOM } = createRequire(import.meta.url)('../../../support/dom.cjs');

const page = { projectId: 'p1', projects: [{ id: 'p1', key: 'HBR', name: 'Harbor', earlierPrefixes: [] }, { id: 'p2', key: 'DK', name: 'Doʻkon & Co', earlierPrefixes: [] }], query: 'card limit', lead: 20 };
const hit = (fields) => ({ type: 'task', id: 'u1', key: 'HBR-1', title: 'Card limits', status: 'planning', projectId: 'p1', foundIn: 'title', excerpt: null, commentId: null, author: null, ...fields });
const group = (items, fields = {}) => ({ words: ['card'], items, nextCursor: null, total: items.length, ...fields });

/** What a row says, where its marks are, and where it goes. */
function read(/** @type {{href:string,html:string}} */ { href, html }) {
  const row = JSDOM.fragment(html);
  return { href, text: row.textContent.replace(/\s+/g, ' ').trim(), marks: [...row.querySelectorAll('mark')].map((mark) => mark.textContent) };
}
const only = (/** @type {any[]} */ groups) => read(groups[0].rows[0]);

test('a task or epic says where its words are, in which project, and opens there', () => {
  for (const [fields, expected] of /** @type {[any,any][]} */ ([
    [{}, { href: '#/task/HBR-1', text: 'HBR-1 Card limits Planning', marks: ['Card'] }],
    [{ foundIn: 'key', title: 'Limits' }, { href: '#/task/HBR-1', text: 'HBR-1 Limits Planning', marks: ['HBR-1'] }],
    [{ title: 'Limits', projectId: 'p2', status: 'in_review', foundIn: 'checklist', excerpt: 'Freeze a card' },
      { href: '#/task/HBR-1', text: 'HBR-1 Limits Doʻkon & Co Checklist Freeze a card In Review', marks: ['card'] }],
    [{ title: 'Limits', foundIn: 'comment', excerpt: 'New <b>card</b>', commentId: 'c 1', author: 'Priya Raman' },
      { href: '#/task/HBR-1?comment=c%201', text: 'HBR-1 Limits Priya Raman New <b>card</b> Planning', marks: ['card'] }],
    [{ type: 'epic', id: 'e1', key: null, title: 'Card controls', projectId: 'p2', status: 'active' },
      { href: '#/roadmap/DK?epic=e1', text: 'Card controls Doʻkon & Co Epic', marks: ['Card'] }],
    [{ type: 'epic', id: 'e1', key: null, title: 'Card controls', status: 'done' },
      { href: '#/roadmap/HBR?epic=e1', text: 'Card controls Epic, done', marks: ['Card'] }],
    // A long text starts a little before its first match, at a whole word.
    [{ title: 'Limits', foundIn: 'description', excerpt: 'Every month the customer sees what each payment card has spent' },
      { href: '#/task/HBR-1', text: 'HBR-1 Limits … what each payment card has spent Planning', marks: ['card'] }],
  ])) {
    assert.deepEqual(only(workGroups({ tasks: group([hit(fields)]) }, page)), expected);
  }
});

test('groups keep their order, count everything they found and offer the rest', () => {
  const items = [1, 2, 3, 4, 5].map((number) => hit({ id: `u${number}`, key: `HBR-${number}` }));
  const groups = workGroups({ close: group([hit()], { words: ['cart'] }), epics: group([]), tasks: group(items, { total: 12, nextCursor: 'next' }) }, page);
  assert.deepEqual(groups.map(({ id, total, more }) => [id, total, more]), [['tasks', 12, 'Show all 12'], ['close', 1, '']]);
  for (const [fields, more] of /** @type {[any,string][]} */ ([
    [{ total: 55, nextCursor: 'next' }, 'Show all 55'], [{ total: 56, nextCursor: 'next' }, 'Show more'],
    [{ total: 5 }, ''], [{ total: 12, nextCursor: 'next', failed: true }, 'Couldn’t load more · Retry'],
  ])) assert.equal(workGroups({ tasks: group(items, fields) }, page)[0].more, more);
  const list = JSDOM.fragment(groupsHtml(groups));
  assert.deepEqual([...list.querySelectorAll('[role="option"]')].map((option) => option.id), [0, 1, 2, 3, 4, 5, 6].map((number) => `search-option-${number}`));
  assert.deepEqual([...list.querySelectorAll('[role="group"]')].map((element) => list.getElementById(element.getAttribute('aria-labelledby')).textContent), ['Tasks 12', 'Close matches 1']);
  assert.equal(groupsHtml([]), '');
  assert.deepEqual([countOf(groups), countOf([groups[1]]), countOf([])], ['13 results', '1 result', 'No results']);
});

test('Knowledge lists names first, then the documents with the words in their text', () => {
  const knowledge = {
    query: 'card limit', shown: 5, fileCount: 2, hitCount: 3,
    files: [{ path: 'product/card-limits.md', folder: false }, { path: 'card/limit', folder: true }],
    documents: [
      { path: 'product/card-limits.md', hits: [{ heading: 'Daily limits', section: 'daily', snippet: 'Each card has a limit' }], total: 1 },
      { path: 'notes.md', hits: [{ heading: 'Card & cash', section: 'cash', snippet: 'A limit for each discard' }, { heading: 'More', section: null, snippet: 'card limit' }], total: 2 },
    ],
  };
  const [found] = knowledgeGroups(knowledge, page);
  assert.deepEqual(found.rows.map(read), [
    { href: '#/knowledge/HBR/blob/product/card-limits.md', text: 'card-limits.md product File', marks: ['card', 'limit'] },
    { href: '#/knowledge/HBR/tree/card/limit', text: 'limit card Folder', marks: ['limit'] },
    { href: '#/knowledge/HBR/blob/notes.md?section=cash', text: 'notes.md Card & cash A limit for each discard File', marks: ['Card', 'limit', 'card'] },
  ]);
  assert.deepEqual([found.heading, found.more, found.old, countOf([found])], ['Knowledge <span>3</span> <em>Harbor</em>', '', false, '3 results']);
  assert.deepEqual(knowledgeGroups({ ...knowledge, shown: 1 }, page)[0].rows.length, 1);
  assert.equal(knowledgeGroups({ ...knowledge, shown: 1 }, page)[0].more, 'Show all 3');
  // The server lists a part of a very long result, and says how long it is.
  const [cut] = knowledgeGroups({ ...knowledge, shown: 1, hitCount: 90 }, page);
  assert.deepEqual([cut.heading, cut.more, countOf([cut])], ['Knowledge <span>3+</span> <em>Harbor</em>', 'Show more', '3+ results']);
  assert.equal(knowledgeGroups({ ...knowledge, shown: 1, fileCount: 90 }, page)[0].more, 'Show more');
  assert.deepEqual(knowledgeGroups({ query: 'x1', shown: 5, files: [], documents: [], fileCount: 0, hitCount: 0 }, page), []);
});
