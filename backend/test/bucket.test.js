const test = require('node:test');
const assert = require('node:assert/strict');
const { floorToDailyBucket, inGpuWindow } = require('../src/services/bucket');

const TZ = 'Europe/Paris';

test('summer 18:30 CEST floors to today 18:00', () => {
  // 18:30 CEST = 16:30 UTC
  assert.equal(
    floorToDailyBucket(new Date('2026-07-15T16:30:00Z'), TZ),
    '2026-07-15T16:00:00.000Z'
  );
});

test('summer 17:59 CEST floors to yesterday 18:00', () => {
  // 17:59 CEST = 15:59 UTC
  assert.equal(
    floorToDailyBucket(new Date('2026-07-15T15:59:00Z'), TZ),
    '2026-07-14T16:00:00.000Z'
  );
});

test('summer exactly 18:00 CEST is today 18:00', () => {
  assert.equal(
    floorToDailyBucket(new Date('2026-07-15T16:00:00Z'), TZ),
    '2026-07-15T16:00:00.000Z'
  );
});

test('winter 18:30 CET floors to today 18:00', () => {
  // 18:30 CET = 17:30 UTC
  assert.equal(
    floorToDailyBucket(new Date('2026-01-15T17:30:00Z'), TZ),
    '2026-01-15T17:00:00.000Z'
  );
});

test('winter 10:00 CET floors to yesterday 18:00', () => {
  assert.equal(
    floorToDailyBucket(new Date('2026-01-15T09:00:00Z'), TZ),
    '2026-01-14T17:00:00.000Z'
  );
});

test('after midnight still uses previous 18:00', () => {
  // 00:30 CEST on 15 Jul = 22:30 UTC on 14 Jul → bucket 14 Jul 18:00 CEST
  assert.equal(
    floorToDailyBucket(new Date('2026-07-14T22:30:00Z'), TZ),
    '2026-07-14T16:00:00.000Z'
  );
});

test('DST spring-forward evening still buckets at 18:00', () => {
  // 2026-03-29 18:30 CEST = 16:30 UTC
  assert.equal(
    floorToDailyBucket(new Date('2026-03-29T16:30:00Z'), TZ),
    '2026-03-29T16:00:00.000Z'
  );
});

test('GPU window is on at 18:00 and 08:59, off at 09:00 and 17:59', () => {
  assert.equal(inGpuWindow(new Date('2026-07-15T16:00:00Z'), TZ), true);  // 18:00
  assert.equal(inGpuWindow(new Date('2026-07-15T06:59:00Z'), TZ), true);  // 08:59
  assert.equal(inGpuWindow(new Date('2026-07-15T07:00:00Z'), TZ), false); // 09:00
  assert.equal(inGpuWindow(new Date('2026-07-15T15:59:00Z'), TZ), false); // 17:59
});
