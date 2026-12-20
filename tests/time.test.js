import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getLocalDay, getLocalTime } from '../src/services/time.js';

describe('time helpers', () => {
  it('Europe/Istanbul saat diliminde gün dönümünü doğru hesaplar', () => {
    const utcLate = new Date('2026-12-18T22:30:00.000Z');
    assert.equal(getLocalDay(utcLate, 'Europe/Istanbul'), '2026-12-19');
    assert.equal(getLocalTime(utcLate, 'Europe/Istanbul'), '01:30');
    assert.equal(getLocalDay(utcLate, 'UTC'), '2026-12-18');
    assert.equal(getLocalTime(utcLate, 'UTC'), '22:30');
  });

  it('gece yarısını 24:00 yerine 00:00 olarak döndürür', () => {
    const istMidnight = new Date('2026-12-18T21:00:00.000Z');
    assert.equal(getLocalDay(istMidnight, 'Europe/Istanbul'), '2026-12-19');
    assert.equal(getLocalTime(istMidnight, 'Europe/Istanbul'), '00:00');
  });

  it('tek haneli saat ve dakikayı sıfırla doldurur', () => {
    const morning = new Date('2026-12-19T06:05:00.000Z');
    assert.equal(getLocalDay(morning, 'Europe/Istanbul'), '2026-12-19');
    assert.equal(getLocalTime(morning, 'Europe/Istanbul'), '09:05');
  });

  it('farklı saat dilimlerini (ör. DST kullanan) destekler', () => {
    const summer = new Date('2026-07-01T15:00:00.000Z');
    const winter = new Date('2026-12-01T15:00:00.000Z');
    assert.equal(getLocalTime(summer, 'America/New_York'), '11:00');
    assert.equal(getLocalTime(winter, 'America/New_York'), '10:00');
  });
});
