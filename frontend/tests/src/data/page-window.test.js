import assert from 'node:assert/strict';
import test from 'node:test';
import {refreshPageWindow} from '../../../src/data/page-window.js';

test('a refreshed first page keeps the pages below it, without what it changed or removed',()=>{
  const previous=[{id:'older',ts:1},{id:'changed',ts:2},{id:'removed',ts:3}],fresh=[{id:'changed',ts:2,text:'New'}];
  assert.deepEqual(refreshPageWindow(previous,fresh,true,item=>item.ts),[previous[0],fresh[0]]);
  assert.deepEqual(refreshPageWindow(previous,fresh,false,item=>item.ts),fresh,'the only page is all there is');
});
