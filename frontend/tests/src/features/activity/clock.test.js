import test from 'node:test';
import assert from 'node:assert/strict';
import {MINUTE,duration,minutesAt,paceAt,totalAt} from '../../../../src/features/activity/clock.js';
import {activityEntry} from '../../../support/helpers.cjs';

const time=(work,waiting=0,noActivity=0,queued=0)=>({work,waiting,noActivity,queued});

test('a duration shows its two largest units, and less than a minute says nothing',()=>{
  for(const [minutes,text] of [[0,''],[1,'1m'],[59,'59m'],[60,'1h'],[927,'15h 27m'],[2879,'47h 59m'],[2880,'2d'],[2881,'2d'],[3065,'2d 3h'],[14400,'10d']])assert.equal(duration(minutes),text,String(minutes));
});

test('the entry that runs goes on in whole minutes, and work stops counting once it is silent',()=>{
  // It began in the last second of minute 10, and its work counts until minute 130.
  const at=11*MINUTE-1000;
  for(const [running,silentAt,now,expected] of [
    ['work',130*MINUTE,at,time(0)],
    ['work',130*MINUTE,11*MINUTE,time(1)],
    ['work',130*MINUTE,130*MINUTE,time(120)],
    ['work',130*MINUTE,190*MINUTE+59_999,time(120,0,60)],
    // A wait and the queue have no limit.
    ['waiting',null,5000*MINUTE,time(0,4990)],
    ['queued',null,40*MINUTE,time(0,0,0,30)],
    // The page's clock is behind the entry that the server just told it of.
    ['work',130*MINUTE,9*MINUTE,time(0)],
  ])assert.deepEqual(minutesAt(activityEntry({at,silentAt,running,minutes:{work:7}}),now),expected,`${running} at ${now/MINUTE}`);
  assert.deepEqual(minutesAt(activityEntry({at,minutes:{work:7,waiting:2}}),500*MINUTE),time(7,2),'one that ended keeps its minutes');
});

test('the times of entries add up, and tell how time passes now',()=>{
  const done=activityEntry({at:0,minutes:{work:20,waiting:5}}),running=activityEntry({at:25*MINUTE,silentAt:145*MINUTE,running:'work'}),waiting=activityEntry({at:25*MINUTE,running:'waiting'});
  assert.deepEqual(totalAt([done,running],150*MINUTE),time(140,5,5));
  assert.equal(paceAt([done,running],145*MINUTE),'work');
  assert.equal(paceAt([done,running],146*MINUTE),'silent');
  assert.equal(paceAt([done,waiting],5000*MINUTE),'waiting');
  assert.equal(paceAt([done],150*MINUTE),undefined);
});
