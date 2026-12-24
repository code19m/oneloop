import assert from 'node:assert/strict';
import test from 'node:test';
import { highlight } from '../../../src/app/markup.js';

test('matches are marked inside escaped text', () => {
  assert.equal(highlight('<b>Short</b> months', ['short']), '&lt;b&gt;<mark>Short</mark>&lt;/b&gt; months');
  assert.equal(highlight('Research & search', ['sea'], { starts: true }), 'Research &amp; <mark>sea</mark>rch');
  assert.equal(highlight('"no" match', ['yes']), '&quot;no&quot; match');
});
