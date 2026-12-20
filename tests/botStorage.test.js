import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBotStorage } from '../src/services/botStorage.js';

function makeDraft(idSuffix, overrides = {}) {
  return {
    id: idSuffix.padStart(64, '0'),
    category: 'dev',
    title: `Haber ${idSuffix}`,
    summary: `Özet ${idSuffix}`,
    question: `Soru ${idSuffix}?`,
    url: `https://example.com/${idSuffix}`,
    source: 'Example',
    text: `💻 *Haber ${idSuffix}*\nÖzet ${idSuffix}`,
    ...overrides,
  };
}

describe('BotStorage', () => {
  it('saveDraft, getDraft, attachMessage ve setStatus akışını doğru çalıştırır', () => {
    const storage = createBotStorage(':memory:', {
      now: () => new Date('2026-12-19T06:00:00.000Z'),
    });
    try {
      const draft = makeDraft('1');
      const key = storage.saveDraft({ draft, trigger: 'cron', day: '2026-12-19' });

      assert.equal(typeof key, 'number');
      assert.equal(storage.getDraft(999), null);

      const saved = storage.getDraft(key);
      assert.equal(saved.key, key);
      assert.equal(saved.draft_id, draft.id);
      assert.deepEqual(saved.draft, draft);
      assert.equal(saved.status, 'pending');
      assert.equal(saved.day, '2026-12-19');
      assert.equal(saved.trigger, 'cron');
      assert.equal(saved.chat_id, null);
      assert.equal(saved.message_id, null);
      assert.equal(saved.shared_by, null);

      assert.equal(storage.attachMessage(key, -100123456, 42), true);
      const attached = storage.getDraft(key);
      assert.equal(attached.chat_id, '-100123456');
      assert.equal(attached.message_id, 42);

      assert.equal(storage.setStatus(key, 'shared', 'Ali'), true);
      const shared = storage.getDraft(key);
      assert.equal(shared.status, 'shared');
      assert.equal(shared.shared_by, 'Ali');

      // sharedBy verilmezse mevcut shared_by korunur
      storage.setStatus(key, 'closed');
      assert.equal(storage.getDraft(key).shared_by, 'Ali');

      assert.throws(() => storage.setStatus(key, /** @type {any} */ ('bilinmeyen')), /Geçersiz taslak durumu/);
    } finally {
      storage.close();
    }
  });

  it('pendingForDay yalnızca ilgili günün pending ve late kayıtlarını döndürür (ADR-011)', () => {
    const storage = createBotStorage(':memory:');
    try {
      const kPending = storage.saveDraft({ draft: makeDraft('a'), trigger: 'cron', day: '2026-12-19', status: 'pending' });
      const kLate = storage.saveDraft({ draft: makeDraft('b'), trigger: 'command', day: '2026-12-19', status: 'late' });
      storage.saveDraft({ draft: makeDraft('c'), trigger: 'command', day: '2026-12-19', status: 'shared' });
      storage.saveDraft({ draft: makeDraft('d'), trigger: 'command', day: '2026-12-19', status: 'closed' });
      storage.saveDraft({ draft: makeDraft('e'), trigger: 'button', day: '2026-12-19', status: 'replaced' });
      storage.saveDraft({ draft: makeDraft('f'), trigger: 'cron', day: '2026-12-18', status: 'pending' });

      const rows = storage.pendingForDay('2026-12-19');
      assert.deepEqual(
        rows.map((r) => r.key),
        [kPending, kLate],
      );
      assert.deepEqual(
        rows.map((r) => r.status),
        ['pending', 'late'],
      );
    } finally {
      storage.close();
    }
  });

  it('chain tek ve çok adımlı parent_key zincirindeki benzersiz draft_id değerlerini döndürür', () => {
    const storage = createBotStorage(':memory:');
    try {
      const d1 = makeDraft('1');
      const d2 = makeDraft('2');
      const d3 = makeDraft('3');

      const k1 = storage.saveDraft({ draft: d1, trigger: 'cron', day: '2026-12-19' });
      const k2 = storage.saveDraft({ draft: d2, trigger: 'button', day: '2026-12-19', parentKey: k1 });
      // Yeniden yaz: aynı draft_id ile yeni key
      const k3 = storage.saveDraft({ draft: d2, trigger: 'button', day: '2026-12-19', parentKey: k2 });
      const k4 = storage.saveDraft({ draft: d3, trigger: 'button', day: '2026-12-19', parentKey: k3 });

      assert.deepEqual(storage.chain(k1), [d1.id]);
      assert.deepEqual(storage.chain(k4), [d3.id, d2.id, d1.id]);
      assert.deepEqual(storage.chain(999), []);
    } finally {
      storage.close();
    }
  });

  it('startRun, finishRun, lastRun, hasMorningRun ve markInterruptedRuns doğru çalışır', () => {
    const storage = createBotStorage(':memory:', { timeZone: 'Europe/Istanbul' });
    try {
      assert.equal(storage.lastRun(), null);
      assert.equal(storage.hasMorningRun('2026-12-19'), false);

      // Başka tetikleyiciler sabah çalışması sayılmaz
      const cmdId = storage.startRun({ trigger: 'command', startedAt: '2026-12-19T06:10:00.000Z' });
      storage.finishRun(cmdId, {
        status: 'ok',
        finishedAt: '2026-12-19T06:10:20.000Z',
        draftId: 'd'.repeat(64),
        source: 'Example',
        totalTokens: 1200,
      });
      assert.equal(storage.hasMorningRun('2026-12-19'), false);

      // Hatalı cron sabah çalışması sayılmaz
      const failedCronId = storage.startRun({ trigger: 'cron', attempt: 1, startedAt: '2026-12-19T06:00:00.000Z' });
      storage.finishRun(failedCronId, {
        status: 'error',
        finishedAt: '2026-12-19T06:00:05.000Z',
        errorCode: 'QUOTA',
        error: '429 RESOURCE_EXHAUSTED',
      });
      assert.equal(storage.hasMorningRun('2026-12-19'), false);

      // Çalışır durumda kalan kayıtlar markInterruptedRuns ile işaretlenir
      const stuckId = storage.startRun({ trigger: 'startup', startedAt: '2026-12-19T06:15:00.000Z' });
      assert.equal(storage.hasMorningRun('2026-12-19'), false);
      const marked = storage.markInterruptedRuns('2026-12-19T06:20:00.000Z');
      assert.equal(marked, 1);
      assert.equal(storage.lastRun().id, stuckId);
      assert.equal(storage.lastRun().status, 'interrupted');
      assert.equal(storage.lastRun().finished_at, '2026-12-19T06:20:00.000Z');

      // Saat dilimi sınırı: UTC 2026-12-18T22:30 -> Istanbul 2026-12-19 01:30
      const okStartupId = storage.startRun({ trigger: 'startup', attempt: 2, startedAt: '2026-12-18T22:30:00.000Z' });
      storage.finishRun(okStartupId, {
        status: 'ok',
        finishedAt: '2026-12-18T22:31:00.000Z',
        draftId: 'e'.repeat(64),
        source: 'Tech',
        totalTokens: 900,
      });
      assert.equal(storage.hasMorningRun('2026-12-19'), true);
      assert.equal(storage.hasMorningRun('2026-12-18'), false);
      assert.equal(storage.hasMorningRun('2026-12-18', 'UTC'), true);

      const latest = storage.lastRun();
      assert.equal(latest.id, okStartupId);
      assert.equal(latest.attempt, 2);
      assert.equal(latest.status, 'ok');
      assert.equal(latest.source, 'Tech');
      assert.equal(latest.total_tokens, 900);
    } finally {
      storage.close();
    }
  });

  it('countManualRunsForDay ve lastManualRun BUSY/RATE_LIMITED ve cron/startup kayıtlarını hariç tutar, yerel güne uyar', () => {
    const storage = createBotStorage(':memory:', { timeZone: 'Europe/Istanbul' });
    try {
      assert.equal(storage.countManualRunsForDay('2026-12-19'), 0);
      assert.equal(storage.lastManualRun(), null);

      // cron ve startup hariç
      const cronId = storage.startRun({ trigger: 'cron', startedAt: '2026-12-19T06:00:00.000Z' });
      storage.finishRun(cronId, { status: 'ok', finishedAt: '2026-12-19T06:00:10.000Z' });
      const startupId = storage.startRun({ trigger: 'startup', startedAt: '2026-12-19T06:05:00.000Z' });
      storage.finishRun(startupId, { status: 'ok', finishedAt: '2026-12-19T06:05:10.000Z' });
      assert.equal(storage.countManualRunsForDay('2026-12-19'), 0);
      assert.equal(storage.lastManualRun(), null);

      // Saat dilimi sınırı: UTC 2026-12-18T22:30 -> Istanbul 2026-12-19 01:30
      const cmdOkId = storage.startRun({ trigger: 'command', startedAt: '2026-12-18T22:30:00.000Z' });
      storage.finishRun(cmdOkId, { status: 'ok', finishedAt: '2026-12-18T22:30:10.000Z' });

      // button + BUSY dışındaki hata sayılır
      const btnErrId = storage.startRun({ trigger: 'button', startedAt: '2026-12-19T07:00:00.000Z' });
      storage.finishRun(btnErrId, {
        status: 'error',
        finishedAt: '2026-12-19T07:00:05.000Z',
        errorCode: 'QUOTA',
        error: '429',
      });

      // BUSY ve RATE_LIMITED hariç
      const busyId = storage.startRun({ trigger: 'command', startedAt: '2026-12-19T07:01:00.000Z' });
      storage.finishRun(busyId, {
        status: 'error',
        finishedAt: '2026-12-19T07:01:00.000Z',
        errorCode: 'BUSY',
        error: 'busy',
      });
      const rateId = storage.startRun({ trigger: 'button', startedAt: '2026-12-19T07:02:00.000Z' });
      storage.finishRun(rateId, {
        status: 'error',
        finishedAt: '2026-12-19T07:02:00.000Z',
        errorCode: 'RATE_LIMITED',
        error: 'limited',
      });

      // Önceki İstanbul günü (UTC 2026-12-18T20:59 -> Istanbul 2026-12-18 23:59)
      const prevDayId = storage.startRun({ trigger: 'command', startedAt: '2026-12-18T20:59:00.000Z' });
      storage.finishRun(prevDayId, { status: 'ok', finishedAt: '2026-12-18T20:59:10.000Z' });

      assert.equal(storage.countManualRunsForDay('2026-12-19'), 2);
      assert.equal(storage.countManualRunsForDay('2026-12-18'), 1);
      assert.equal(storage.countManualRunsForDay('2026-12-18', 'UTC'), 2);
      assert.equal(storage.lastManualRun().id, prevDayId);

      // Daha yeni BUSY, RATE_LIMITED ve cron kayıtları lastManualRun değerini değiştirmez
      const newerBusy = storage.startRun({ trigger: 'command', startedAt: '2026-12-19T08:00:00.000Z' });
      storage.finishRun(newerBusy, {
        status: 'error',
        finishedAt: '2026-12-19T08:00:00.000Z',
        errorCode: 'BUSY',
        error: 'busy',
      });
      const newerCron = storage.startRun({ trigger: 'cron', startedAt: '2026-12-19T08:01:00.000Z' });
      storage.finishRun(newerCron, { status: 'ok', finishedAt: '2026-12-19T08:01:05.000Z' });
      const newerInterrupted = storage.startRun({
        trigger: 'command',
        startedAt: '2026-12-19T08:02:00.000Z',
      });
      storage.markInterruptedRuns('2026-12-19T08:02:05.000Z');
      assert.notEqual(storage.lastManualRun().id, newerInterrupted);
      assert.equal(storage.lastManualRun().id, prevDayId);
    } finally {
      storage.close();
    }
  });

  it('hasSharedForDay yalnızca ilgili günde shared taslak varsa true döndürür', () => {
    const storage = createBotStorage(':memory:', { timeZone: 'Europe/Istanbul' });
    try {
      storage.saveDraft({ draft: makeDraft('p'), trigger: 'cron', day: '2026-12-19', status: 'pending' });
      assert.equal(storage.hasSharedForDay('2026-12-19'), false);
      assert.equal(storage.hasSharedForDay('2026-12-20'), false);

      storage.saveDraft({ draft: makeDraft('s'), trigger: 'cron', day: '2026-12-19', status: 'shared' });
      assert.equal(storage.hasSharedForDay('2026-12-19'), true);
      assert.equal(storage.hasSharedForDay('2026-12-20'), false);
    } finally {
      storage.close();
    }
  });

  it('dosya yolunda üst klasörleri oluşturur, WAL ve busy_timeout ayarlar', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdg-bot-storage-'));
    const dbPath = path.join(tmpDir, 'nested', 'dir', 'test.sqlite');
    const storage = createBotStorage(dbPath);
    try {
      assert.equal(fs.existsSync(path.dirname(dbPath)), true);
      assert.equal(storage.db.pragma('journal_mode', { simple: true }), 'wal');
      assert.equal(storage.db.pragma('busy_timeout', { simple: true }), 5000);
    } finally {
      storage.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
