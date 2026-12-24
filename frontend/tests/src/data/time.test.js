import test from 'node:test';
import assert from 'node:assert/strict';
import {formatInstant,instantAt,secondsToMilliseconds} from '../../../src/data/time.js';

test('API seconds use one explicit conversion, including far-future and negative instants',()=>{
  for(const seconds of [0,-1,1_800_000_000,100_000_000_001])assert.equal(secondsToMilliseconds(seconds),seconds*1000);
  for(const value of [null,undefined,NaN,Infinity])assert.equal(secondsToMilliseconds(value),undefined);
});

test('a day and a time name the instant when the zone shows them, also around clock changes',()=>{
  const unexpected=message=>assert.fail(message);
  for(const [zone,day,time,instant] of [
    ['UTC','2026-12-23','16:47','2026-12-23T16:47:00Z'],
    ['Asia/Tashkent','2026-12-24','00:10','2026-12-23T19:10:00Z'],
    ['America/New_York','2026-12-23','20:15','2026-12-24T01:15:00Z'],
    // The clocks go forward: 01:59 is followed by 03:00.
    ['America/New_York','2026-03-08','01:30','2026-03-08T06:30:00Z'],
    ['America/New_York','2026-03-08','03:30','2026-03-08T07:30:00Z'],
    ['Europe/Berlin','2026-03-29','01:30','2026-03-29T00:30:00Z'],
    ['Europe/Berlin','2026-03-29','03:30','2026-03-29T01:30:00Z'],
    // The clocks go back: the hour before the change comes twice.
    ['America/New_York','2026-11-01','00:30','2026-11-01T04:30:00Z'],
    ['America/New_York','2026-11-01','02:30','2026-11-01T07:30:00Z'],
    ['Europe/Berlin','2026-10-25','01:30','2026-10-24T23:30:00Z'],
    ['Europe/Berlin','2026-10-25','03:30','2026-10-25T02:30:00Z'],
  ]){
    const at=instantAt(day,time,zone,unexpected);
    assert.equal(new Date(at).toISOString().replace('.000',''),instant,`${zone} ${day} ${time}`);
    assert.equal(formatInstant(at,zone,unexpected),`${day} ${time}:00`);
  }
});
