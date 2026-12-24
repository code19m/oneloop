// @ts-check

/**
 * How every search compares text: case, accents and apostrophes make no
 * difference, so `qongiroq` and `qo'ng'iroq` find `Qoʻngʻiroq`. The server
 * compares the same way in src/matching.rs, and both sides are tested with the
 * cases in tests/fixtures/matching.json.
 */

/** The part of a query that is read, and the most words it gives. */
const QUERY_CHARACTERS_MAX = 200, WORDS_MAX = 8;

const ACCENTS = /[\u0300-\u036f]/g;
/** Every mark people type for an apostrophe, or for the letters oʻ and gʻ. */
const APOSTROPHES = /['`´\u02bb\u02bc\u2018\u2019]/g;
const LETTER = /[\p{Alphabetic}\p{N}]/u;

/** What `fold` makes of one character: usually one other, and nothing of an apostrophe or an accent. */
function foldCharacter(/** @type {string} */ character) {
  if (character < '\x80') return character === "'" || character === '`' ? '' : character.toLowerCase();
  // Characters built from more than a letter and its accents, such as Hangul syllables, stay whole.
  const bare = character.normalize('NFD').replace(ACCENTS, '');
  return ([...bare].length > 1 ? character : bare).replace(APOSTROPHES, '').toLowerCase();
}

/** Text as searches compare it: in lower case, without accents and apostrophes. */
export function fold(/** @type {string} */ text) {
  let folded = '';
  for (const character of text) folded += foldCharacter(character);
  return folded;
}

const distinct = (/** @type {string} */ query, /** @type {RegExp} */ separator) =>
  [...new Set(fold([...query].slice(0, QUERY_CHARACTERS_MAX).join('')).split(separator).filter(Boolean))].slice(0, WORDS_MAX);

/** The folded parts of a query between spaces, each once. A filter that finds text anywhere looks for all of them. */
export const terms = (/** @type {string} */ query) => distinct(query, /\s+/u);

/** Whether each part of a query is somewhere in one of `texts`, as the Board's filter and the lists to choose from find them. */
export function matchesText(/** @type {string} */ query, /** @type {string[]} */ ...texts) {
  const parts = terms(query), folded = parts.length ? texts.map(fold) : [];
  return parts.every((part) => folded.some((text) => text.includes(part)));
}

/** The folded words of a query, letters and digits only, each once. Search across projects looks for words that start with them. */
export const words = (/** @type {string} */ query) => distinct(query, /[^\p{Alphabetic}\p{N}]+/u);

/** Whether the words of a query are enough to search across projects: two letters, or a digit. */
export const searchable = (/** @type {string[]} */ words) => [...words.join('')].length > 1 || words.some((word) => /\p{N}/u.test(word));

/**
 * Where `text` holds any of the folded `parts`: ranges of its characters, in
 * order and apart. With `starts`, only at the start of a word.
 * @param {string} text @param {string[]} parts @param {{starts?:boolean}} [options]
 * @returns {{start:number,end:number}[]}
 */
export function matchRanges(text, parts, { starts = false } = {}) {
  // Where in `text` each character of the folded text came from.
  let folded = '', at = 0;
  const from = /** @type {number[]} */ ([]), to = /** @type {number[]} */ ([]);
  for (const character of text) {
    const piece = foldCharacter(character);
    folded += piece;
    for (let unit = 0; unit < piece.length; unit += 1) { from.push(at); to.push(at + character.length); }
    at += character.length;
    // An accent of its own belongs to the letter before it.
    if (!piece && to.length && /^[\u0300-\u036f]/.test(character)) to[to.length - 1] = at;
  }
  const found = /** @type {{start:number,end:number}[]} */ ([]);
  for (const part of parts) {
    for (let index = folded.indexOf(part); index >= 0; index = folded.indexOf(part, index + 1)) {
      if (starts && index && LETTER.test(characterBefore(folded, index))) continue;
      found.push({ start: from[index], end: to[index + part.length - 1] });
    }
  }
  const ranges = /** @type {{start:number,end:number}[]} */ ([]);
  for (const range of found.sort((a, b) => a.start - b.start)) {
    const last = ranges.at(-1);
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else ranges.push(range);
  }
  return ranges;
}

/** The whole character that ends just before `index`. */
const characterBefore = (/** @type {string} */ text, /** @type {number} */ index) => [...text.slice(Math.max(0, index - 2), index)].at(-1) ?? '';
