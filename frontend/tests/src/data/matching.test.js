import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { matchesBoardFilters, normalizeBoardFilters } from '../../../src/data/board-filters.js';
import { fold, matchRanges, searchable, terms, words } from '../../../src/data/matching.js';

/** What the server's searches match too: src/matching.rs and the Board's filter run the same cases. */
const cases = JSON.parse(readFileSync(new URL('../../../../tests/fixtures/matching.json', import.meta.url), 'utf8'));

test('text, queries and the Board filter compare as they do on the server', () => {
  for (const [text, folded] of cases.fold) assert.equal(fold(text), folded, text);
  for (const [query, parts] of cases.terms) assert.deepEqual(terms(query), parts, query);
  for (const [query, parts] of cases.words) assert.deepEqual(words(query), parts, query);
  for (const [query, enough] of cases.searchable) assert.equal(searchable(words(query)), enough, query);
  for (const [search, key, title, matches] of cases.filter) {
    const task = { key, title, trackId: 't1', epicId: null, assigneeIds: [], blocked: false };
    assert.equal(matchesBoardFilters(task, normalizeBoardFilters({ search })), matches, `${search} in ${key} ${title}`);
  }
});

test('matches are found in the text as it is written', () => {
  for (const [text, parts, options, found] of /** @type {[string,string[],{starts?:boolean},string[]][]} */ ([
    ['Short months, short', ['short'], {}, ['Short', 'short']],
    ['a.b', ['.'], {}, ['.']],
    ['Qoʻngʻiroq jadvali', ['qongiroq'], {}, ['Qoʻngʻiroq']],
    // The accent after a letter goes with it, whether or not it is a character of its own.
    ['Crème bru\u0302le\u0301e', ['creme', 'brulee'], {}, ['Crème', 'bru\u0302le\u0301e']],
    ['𝒳 search', ['search'], {}, ['search']],
    ['Research Search engine', ['sear'], { starts: true }, ['Sear']],
    // Matches that touch or overlap are one.
    ['notification', ['notif', 'tifica', 'tion'], {}, ['notification']],
    ['nothing here', ['zebra'], {}, []],
  ])) {
    assert.deepEqual(matchRanges(text, parts, options).map(({ start, end }) => text.slice(start, end)), found, text);
  }
});
