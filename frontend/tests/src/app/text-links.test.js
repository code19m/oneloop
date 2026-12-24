import assert from 'node:assert/strict';
import test from 'node:test';
import { linkText } from '../../../src/app/text-links.js';
import { useGlobals } from '../../support/helpers.cjs';

/** The address of a task of WEB, the one project this person sees. */
const taskLink = (key) => key.startsWith('WEB-') ? `#/task/${key}` : null;
const out = (url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
const key = (name) => `<a class="task-key-link" href="#/task/${name}">${name}</a>`;

test('web addresses and the keys of tasks this person can see are links, and the rest of the text stays as typed', (t) => {
  useGlobals(t, { location: new URL('https://oneloop.test/#/board/WEB') });
  for (const [text, html] of [
    ['See https://example.test/a?b=1&c=2 today', `See ${out('https://example.test/a?b=1&amp;c=2')} today`],
    ['WEB-001, WEB-1042 and\nWEB-007.', `${key('WEB-001')}, ${key('WEB-1042')} and\n${key('WEB-007')}.`],
    // Pages of this oneloop open here, with or without `#`, and keep the text.
    ['https://oneloop.test/#/task/WEB-001', '<a href="#/task/WEB-001">https://oneloop.test/#/task/WEB-001</a>'],
    ['https://oneloop.test/board/WEB', '<a href="#/board/WEB">https://oneloop.test/board/WEB</a>'],
    ['https://oneloop.test/#/board/WEB?search=a&track=t1', '<a href="#/board/WEB?search=a&amp;track=t1">https://oneloop.test/#/board/WEB?search=a&amp;track=t1</a>'],
    // A sentence's punctuation and brackets are not the address's.
    ['(https://example.test/a).', `(${out('https://example.test/a')}).`],
    ['«https://example.test/a», „https://example.test/b“', `«${out('https://example.test/a')}», „${out('https://example.test/b')}“`],
    ['‹https://example.test/a› 「https://example.test/b」。', `‹${out('https://example.test/a')}› 「${out('https://example.test/b')}」。`],
    ['[docs](https://example.test/a) <https://example.test/b>', `[docs](${out('https://example.test/a')}) &lt;${out('https://example.test/b')}&gt;`],
    ['https://example.test/Rust_(language)', out('https://example.test/Rust_(language)')],
    ['**https://example.test/a**?! _https://example.test/b_', `**${out('https://example.test/a')}**?! _${out('https://example.test/b')}_`],
    ['Https://Example.test/A', out('Https://Example.test/A')],
    ['www.example.test/a, or Www.', '<a href="http://www.example.test/a" target="_blank" rel="noopener noreferrer">www.example.test/a</a>, or Www.'],
    ['https://example.test/WEB-001', out('https://example.test/WEB-001')],
    // What only looks like a link stays text.
    ['APP-001 web-001 WEB-01 WEB-0001 AWEB-001x UTF-008', 'APP-001 web-001 WEB-01 WEB-0001 AWEB-001x UTF-008'],
    ['https:// http://... javascript:alert(1) ftp://example.test xhttps://example.test http\u017f://example.test', 'https:// http://... javascript:alert(1) ftp://example.test xhttps://example.test http\u017f://example.test'],
    ['<img src=x onerror="alert(1)"> & \'', '&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;'],
    ['https://example.test/"onmouseover="alert(1)', `${out('https://example.test/')}&quot;onmouseover=&quot;alert(1)`],
    ['', ''],
  ]) assert.equal(linkText(text, taskLink), html, text);
});
