import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createBotStorage } from '../src/services/botStorage.js';
import { createDraftService } from '../src/services/draftService.js';
import { BusyError, HardTimeoutError, RateLimitError } from '../src/services/errors.js';
import { createLogger } from '../src/services/logger.js';

function makeDraft(idSuffix = '1', overrides = {}) {
  return {
    id: idSuffix.padStart(64, 'a'),
    category: 'dev',
    title: `Başlık ${idSuffix}`,
    summary: `Özet ${idSuffix}.`,
    question: `Soru ${idSuffix}?`,
    url: `https://example.com/${idSuffix}`,
    source: 'Example Blog',
    text: `💻 *Başlık ${idSuffix}*\nÖzet ${idSuffix}.\n🔗 Detaylı bilgi için: https://example.com/${idSuffix}\n💬 Soru ${idSuffix}?`,
    ...overrides,
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 12) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function createFakeClockAndTimers(startIso = '2026-12-19T06:00:00.000Z') {
  let nowMs = Date.parse(startIso);
  let nextId = 1;
  /** @type {Map<number, { id: number, at: number, fn: Function }>} */
  const scheduled = new Map();
  /** @type {number[]} */
  const clearedIds = [];

  const clock = () => new Date(nowMs);
  const timers = {
    setTimeout(fn, delay = 0) {
      const id = nextId;
      nextId += 1;
      scheduled.set(id, { id, at: nowMs + delay, fn });
      return /** @type {any} */ (id);
    },
    clearTimeout(id) {
      const numId = /** @type {any} */ (id);
      if (scheduled.delete(numId)) {
        clearedIds.push(numId);
      }
    },
  };

  async function advance(ms) {
    const target = nowMs + ms;
    while (true) {
      let nextTask = null;
      for (const task of scheduled.values()) {
        if (task.at <= target && (!nextTask || task.at < nextTask.at || (task.at === nextTask.at && task.id < nextTask.id))) {
          nextTask = task;
        }
      }
      if (!nextTask) break;
      nowMs = nextTask.at;
      scheduled.delete(nextTask.id);
      nextTask.fn();
      await flushMicrotasks();
    }
    nowMs = target;
    await flushMicrotasks();
  }

  return {
    clock,
    timers,
    advance,
    pendingCount: () => scheduled.size,
    clearedCount: () => clearedIds.length,
  };
}

function createLogSpy(clock) {
  /** @type {string[]} */
  const lines = [];
  const logger = createLogger({
    writer: (line) => lines.push(line),
    errorWriter: (line) => lines.push(line),
    now: clock,
  });
  return {
    logger,
    lines,
    entries: () => lines.map((line) => JSON.parse(line)),
  };
}

function getAllRuns(storage) {
  return storage.db.prepare('SELECT * FROM runs ORDER BY id ASC').all();
}

const DEFAULT_CONFIG = {
  timezone: 'Europe/Istanbul',
  slowNoticeMs: 45000,
  hardTimeoutMs: 180000,
  retryDelayMs: 120000,
};

describe('createDraftService', () => {
  it('normal akışta taslağı pending kaydeder, runs metriklerini ve tek satır log yazar', async () => {
    const fake = createFakeClockAndTimers('2026-12-19T06:00:00.000Z');
    const storage = createBotStorage(':memory:', { now: fake.clock, timeZone: DEFAULT_CONFIG.timezone });
    const logSpy = createLogSpy(fake.clock);
    const draft = makeDraft('1');
    const deferred = createDeferred();
    let capturedOpts;

    const service = createDraftService({
      storage,
      clock: fake.clock,
      timers: fake.timers,
      config: DEFAULT_CONFIG,
      logger: logSpy.logger,
      generate: (opts) => {
        capturedOpts = opts;
        return deferred.promise;
      },
    });

    try {
      const runPromise = service.run({
        trigger: 'command',
        sameItemId: 'same-123',
        excludeIds: ['ex-1'],
        parentKey: null,
      });
      assert.equal(service.isBusy(), true);

      capturedOpts.onMetrics({
        mode: 'rewrite',
        selectedId: draft.id,
        source: 'Metrics Source',
        usage: { promptTokens: 500, outputTokens: 250, totalTokens: 750 },
      });

      await fake.advance(5000);
      deferred.resolve(draft);
      const result = await runPromise;

      assert.equal(service.isBusy(), false);
      assert.deepEqual(result.draft, draft);
      assert.equal(typeof result.key, 'number');
      assert.equal(typeof result.runId, 'number');
      assert.equal(capturedOpts.sameItemId, 'same-123');
      assert.deepEqual(capturedOpts.excludeIds, ['ex-1']);

      const saved = storage.getDraft(result.key);
      assert.equal(saved.status, 'pending');
      assert.equal(saved.day, '2026-12-19');
      assert.equal(saved.trigger, 'command');
      assert.equal(saved.draft_id, draft.id);

      const runs = getAllRuns(storage);
      assert.equal(runs.length, 1);
      assert.equal(runs[0].status, 'ok');
      assert.equal(runs[0].trigger, 'command');
      assert.equal(runs[0].attempt, 1);
      assert.equal(runs[0].draft_id, draft.id);
      assert.equal(runs[0].source, 'Metrics Source');
      assert.equal(runs[0].total_tokens, 750);
      assert.equal(runs[0].error_code, null);

      assert.equal(logSpy.lines.length, 1);
      assert.equal(logSpy.lines[0].includes('\n'), false);
      const entry = logSpy.entries()[0];
      assert.equal(entry.event, 'draft_run');
      assert.equal(entry.status, 'ok');
      assert.equal(entry.trigger, 'command');
      assert.equal(entry.source, 'Metrics Source');
      assert.equal(entry.totalTokens, 750);
      assert.equal(entry.durationMs, 5000);
    } finally {
      storage.close();
    }
  });

  it('ikinci eşzamanlı command isteği beklemeden BusyError alır', async () => {
    const fake = createFakeClockAndTimers();
    const storage = createBotStorage(':memory:', { now: fake.clock });
    const logSpy = createLogSpy(fake.clock);
    const deferred = createDeferred();
    let calls = 0;

    const service = createDraftService({
      storage,
      clock: fake.clock,
      timers: fake.timers,
      config: DEFAULT_CONFIG,
      logger: logSpy.logger,
      generate: () => {
        calls += 1;
        return deferred.promise;
      },
    });

    try {
      const first = service.run({ trigger: 'command' });
      assert.equal(service.isBusy(), true);

      await assert.rejects(
        () => service.run({ trigger: 'command' }),
        (err) => {
          assert.equal(err instanceof BusyError, true);
          assert.equal(err.classified.code, 'BUSY');
          assert.equal(err.classified.transient, true);
          return true;
        },
      );
      assert.equal(calls, 1);

      deferred.resolve(makeDraft('2'));
      await first;
      assert.equal(service.isBusy(), false);
    } finally {
      storage.close();
    }
  });

  it('slowNoticeMs anında onSlow çağrılır ve zamanlayıcı başarıda temizlenir', async () => {
    const fake = createFakeClockAndTimers();
    const storage = createBotStorage(':memory:', { now: fake.clock });
    const logSpy = createLogSpy(fake.clock);
    const d1 = createDeferred();
    let slowCount = 0;

    const service = createDraftService({
      storage,
      clock: fake.clock,
      timers: fake.timers,
      config: DEFAULT_CONFIG,
      logger: logSpy.logger,
      generate: () => d1.promise,
    });

    try {
      const p1 = service.run({
        trigger: 'command',
        onSlow: () => {
          slowCount += 1;
          throw new Error('telegram edit failed');
        },
      });

      await fake.advance(44999);
      assert.equal(slowCount, 0);

      await fake.advance(1);
      assert.equal(slowCount, 1);
      // onSlow hatası yutulup loglanır, üretim devam eder.
      assert.equal(logSpy.entries().some((e) => e.event === 'draft_slow_notice_failed'), true);

      d1.resolve(makeDraft('3'));
      await p1;
      assert.equal(fake.pendingCount(), 0);

      // Başarı 45 sn'den önce gelirse onSlow çağrılmaz ve zamanlayıcı temizlenir.
      const d2 = createDeferred();
      let slowCount2 = 0;
      const clearedBefore = fake.clearedCount();
      const service2 = createDraftService({
        storage,
        clock: fake.clock,
        timers: fake.timers,
        config: DEFAULT_CONFIG,
        logger: logSpy.logger,
        generate: () => d2.promise,
      });

      const p2 = service2.run({
        trigger: 'command',
        onSlow: () => {
          slowCount2 += 1;
        },
      });
      await fake.advance(10000);
      d2.resolve(makeDraft('4'));
      await p2;

      assert.equal(fake.clearedCount(), clearedBefore + 2);
      assert.equal(fake.pendingCount(), 0);
      await fake.advance(60000);
      assert.equal(slowCount2, 0);
    } finally {
      storage.close();
    }
  });

  it('hardTimeoutMs anında TIMEOUT fırlatır, kilidi açar ve geç gelen sonucu late kaydedip onLate çağırır', async () => {
    const fake = createFakeClockAndTimers('2026-12-19T06:00:00.000Z');
    const storage = createBotStorage(':memory:', { now: fake.clock, timeZone: DEFAULT_CONFIG.timezone });
    const logSpy = createLogSpy(fake.clock);
    const lateDraft = makeDraft('5');
    const deferred = createDeferred();
    let capturedOpts;
    /** @type {any[]} */
    const lateCalls = [];

    const service = createDraftService({
      storage,
      clock: fake.clock,
      timers: fake.timers,
      config: DEFAULT_CONFIG,
      logger: logSpy.logger,
      onLate: async (payload) => {
        lateCalls.push(payload);
      },
      generate: (opts) => {
        capturedOpts = opts;
        return deferred.promise;
      },
    });

    try {
      const runPromise = service.run({ trigger: 'command', parentKey: null });
      const rejection = assert.rejects(
        () => runPromise,
        (err) => {
          assert.equal(err instanceof HardTimeoutError, true);
          assert.equal(err.classified.code, 'TIMEOUT');
          assert.equal(err.classified.transient, false);
          return true;
        },
      );

      await fake.advance(180000);
      await rejection;

      assert.equal(service.isBusy(), false);
      const runsAfterTimeout = getAllRuns(storage);
      assert.equal(runsAfterTimeout.length, 1);
      assert.equal(runsAfterTimeout[0].status, 'error');
      assert.equal(runsAfterTimeout[0].error_code, 'TIMEOUT');

      // Şimdi arka plan çağrısı 30 sn sonra başarıyla tamamlansın.
      capturedOpts.onMetrics({
        mode: 'generate',
        selectedId: lateDraft.id,
        source: 'Late Source',
        usage: { totalTokens: 1111 },
      });
      await fake.advance(30000);
      deferred.resolve(lateDraft);
      await flushMicrotasks();
      await service.waitForActive(1000);

      assert.equal(lateCalls.length, 1);
      assert.deepEqual(lateCalls[0].draft, lateDraft);
      assert.equal(lateCalls[0].trigger, 'command');

      const saved = storage.getDraft(lateCalls[0].key);
      assert.equal(saved.status, 'late');
      assert.equal(saved.draft_id, lateDraft.id);

      const runsAfterLate = getAllRuns(storage);
      assert.equal(runsAfterLate.length, 1);
      assert.equal(runsAfterLate[0].status, 'ok');
      assert.equal(runsAfterLate[0].draft_id, lateDraft.id);
      assert.equal(runsAfterLate[0].source, 'Late Source');
      assert.equal(runsAfterLate[0].total_tokens, 1111);
      assert.equal(runsAfterLate[0].error_code, null);
      assert.equal(runsAfterLate[0].error, null);

      const lateLog = logSpy.entries().find((e) => e.event === 'draft_run' && e.late === true);
      assert.ok(lateLog);
      assert.equal(lateLog.status, 'ok');
      assert.equal(lateLog.totalTokens, 1111);
    } finally {
      storage.close();
    }
  });

  it('hardTimeoutMs sonrası arka plan hatası unhandledRejection üretmez ve error olarak kaydedilir', async () => {
    const fake = createFakeClockAndTimers();
    const storage = createBotStorage(':memory:', { now: fake.clock });
    const logSpy = createLogSpy(fake.clock);
    const deferred = createDeferred();
    let unhandled = false;
    const onUnhandled = () => {
      unhandled = true;
    };
    process.on('unhandledRejection', onUnhandled);

    const service = createDraftService({
      storage,
      clock: fake.clock,
      timers: fake.timers,
      config: DEFAULT_CONFIG,
      logger: logSpy.logger,
      generate: () => deferred.promise,
    });

    try {
      const rejection = assert.rejects(() => service.run({ trigger: 'command' }), HardTimeoutError);
      await fake.advance(180000);
      await rejection;

      await fake.advance(5000);
      deferred.reject(Object.assign(new Error('503 Service Unavailable'), { status: 503 }));
      await flushMicrotasks();
      await service.waitForActive(1000);

      assert.equal(unhandled, false);
      const runs = getAllRuns(storage);
      assert.equal(runs[0].status, 'error');
      assert.equal(runs[0].error_code, 'NETWORK');
      assert.equal(runs[0].error, '503 Service Unavailable');
    } finally {
      process.off('unhandledRejection', onUnhandled);
      storage.close();
    }
  });

  it('cron + geçici hata (429 / QUOTA) tek kez tekrar eder ve ikinci denemede başarı kaydeder', async () => {
    const fake = createFakeClockAndTimers();
    const storage = createBotStorage(':memory:', { now: fake.clock });
    const logSpy = createLogSpy(fake.clock);
    const draft = makeDraft('6');
    let calls = 0;

    const service = createDraftService({
      storage,
      clock: fake.clock,
      timers: fake.timers,
      config: DEFAULT_CONFIG,
      logger: logSpy.logger,
      generate: async (opts) => {
        calls += 1;
        if (calls === 1) {
          throw Object.assign(new Error('RESOURCE_EXHAUSTED'), { status: 429 });
        }
        opts.onMetrics({
          selectedId: draft.id,
          source: 'Retry Source',
          usage: { totalTokens: 420 },
        });
        return draft;
      },
    });

    try {
      const runPromise = service.run({ trigger: 'cron' });
      await flushMicrotasks();
      assert.equal(calls, 1);

      await fake.advance(119999);
      assert.equal(calls, 1);

      await fake.advance(1);
      const result = await runPromise;

      assert.equal(calls, 2);
      assert.deepEqual(result.draft, draft);

      const runs = getAllRuns(storage);
      assert.equal(runs.length, 2);
      assert.equal(runs[0].trigger, 'cron');
      assert.equal(runs[0].attempt, 1);
      assert.equal(runs[0].status, 'error');
      assert.equal(runs[0].error_code, 'QUOTA');

      assert.equal(runs[1].trigger, 'cron');
      assert.equal(runs[1].attempt, 2);
      assert.equal(runs[1].status, 'ok');
      assert.equal(runs[1].source, 'Retry Source');
      assert.equal(runs[1].total_tokens, 420);
    } finally {
      storage.close();
    }
  });

  it('cron + BusyError durumunda retryDelayMs sonra attempt 2 ile tek kez tekrar eder', async () => {
    const fake = createFakeClockAndTimers();
    const storage = createBotStorage(':memory:', { now: fake.clock });
    const logSpy = createLogSpy(fake.clock);
    const activeDeferred = createDeferred();
    const cronDraft = makeDraft('7');
    let calls = 0;

    const service = createDraftService({
      storage,
      clock: fake.clock,
      timers: fake.timers,
      config: DEFAULT_CONFIG,
      logger: logSpy.logger,
      generate: async () => {
        calls += 1;
        if (calls === 1) return activeDeferred.promise;
        return cronDraft;
      },
    });

    try {
      const firstCmd = service.run({ trigger: 'command' });
      const cronPromise = service.run({ trigger: 'cron' });
      await flushMicrotasks();

      // İlk cron denemesi meşgule çarptı; hemen ikinci çağrı yapılmadı.
      assert.equal(calls, 1);

      // İlk komut biter, kilit açılır.
      activeDeferred.resolve(makeDraft('8'));
      await firstCmd;

      await fake.advance(120000);
      const cronResult = await cronPromise;

      assert.equal(calls, 2);
      assert.deepEqual(cronResult.draft, cronDraft);

      const runs = getAllRuns(storage);
      assert.equal(runs.length, 3);
      assert.equal(runs[1].trigger, 'cron');
      assert.equal(runs[1].attempt, 1);
      assert.equal(runs[1].error_code, 'BUSY');
      assert.equal(runs[2].trigger, 'cron');
      assert.equal(runs[2].attempt, 2);
      assert.equal(runs[2].status, 'ok');
    } finally {
      storage.close();
    }
  });

  it('cron + kalıcı hata (NO_API_KEY) tekrar etmeden doğrudan hata fırlatır', async () => {
    const fake = createFakeClockAndTimers();
    const storage = createBotStorage(':memory:', { now: fake.clock });
    const logSpy = createLogSpy(fake.clock);
    let calls = 0;

    const service = createDraftService({
      storage,
      clock: fake.clock,
      timers: fake.timers,
      config: DEFAULT_CONFIG,
      logger: logSpy.logger,
      generate: async () => {
        calls += 1;
        throw new Error('GEMINI_API_KEY tanimli degil');
      },
    });

    try {
      await assert.rejects(
        () => service.run({ trigger: 'cron' }),
        (err) => {
          assert.equal(err.classified.code, 'NO_API_KEY');
          assert.equal(err.classified.transient, false);
          return true;
        },
      );
      assert.equal(calls, 1);
      assert.equal(fake.pendingCount(), 0);
      assert.equal(getAllRuns(storage).length, 1);
    } finally {
      storage.close();
    }
  });

  it('cron + iki geçici hata sonrasında üçüncü deneme yapmadan son hatayı fırlatır', async () => {
    const fake = createFakeClockAndTimers();
    const storage = createBotStorage(':memory:', { now: fake.clock });
    const logSpy = createLogSpy(fake.clock);
    let calls = 0;

    const service = createDraftService({
      storage,
      clock: fake.clock,
      timers: fake.timers,
      config: DEFAULT_CONFIG,
      logger: logSpy.logger,
      generate: async () => {
        calls += 1;
        if (calls === 1) {
          throw Object.assign(new Error('429 RESOURCE_EXHAUSTED'), { status: 429 });
        }
        throw new Error('fetch failed');
      },
    });

    try {
      const promise = service.run({ trigger: 'cron' });
      const check = assert.rejects(
        () => promise,
        (err) => {
          assert.equal(err.classified.code, 'NETWORK');
          assert.equal(err.classified.transient, true);
          return true;
        },
      );
      await flushMicrotasks();
      await fake.advance(120000);
      await check;

      assert.equal(calls, 2);
      const runs = getAllRuns(storage);
      assert.equal(runs.length, 2);
      assert.equal(runs[0].attempt, 1);
      assert.equal(runs[0].error_code, 'QUOTA');
      assert.equal(runs[1].attempt, 2);
      assert.equal(runs[1].error_code, 'NETWORK');
    } finally {
      storage.close();
    }
  });

  it('command + geçici hata tekrar etmez', async () => {
    const fake = createFakeClockAndTimers();
    const storage = createBotStorage(':memory:', { now: fake.clock });
    const logSpy = createLogSpy(fake.clock);
    let calls = 0;

    const service = createDraftService({
      storage,
      clock: fake.clock,
      timers: fake.timers,
      config: DEFAULT_CONFIG,
      logger: logSpy.logger,
      generate: async () => {
        calls += 1;
        throw Object.assign(new Error('RESOURCE_EXHAUSTED'), { status: 429 });
      },
    });

    try {
      await assert.rejects(
        () => service.run({ trigger: 'command' }),
        (err) => {
          assert.equal(err.classified.code, 'QUOTA');
          return true;
        },
      );
      assert.equal(calls, 1);
      assert.equal(fake.pendingCount(), 0);
      assert.equal(getAllRuns(storage).length, 1);
    } finally {
      storage.close();
    }
  });

  it('manuel cooldown aktifken startRun çağırmadan RATE_LIMITED fırlatır ve süre geçince izin verir', async () => {
    const fake = createFakeClockAndTimers('2026-12-19T06:00:00.000Z');
    const storage = createBotStorage(':memory:', { now: fake.clock, timeZone: DEFAULT_CONFIG.timezone });
    const logSpy = createLogSpy(fake.clock);
    let calls = 0;

    const service = createDraftService({
      storage,
      clock: fake.clock,
      timers: fake.timers,
      config: { ...DEFAULT_CONFIG, manualCooldownMs: 30000, dailyManualLimit: 15 },
      logger: logSpy.logger,
      generate: async () => {
        calls += 1;
        await fake.advance(5000);
        return makeDraft(String(calls));
      },
    });

    try {
      await service.run({ trigger: 'command' });
      assert.equal(calls, 1);
      assert.equal(getAllRuns(storage).length, 1);

      // Bitişten (06:00:05) 12 sn sonra hâlâ cooldown içinde (kalan: 18 sn)
      await fake.advance(12000);
      await assert.rejects(
        () => service.run({ trigger: 'button' }),
        (err) => {
          assert.equal(err instanceof RateLimitError, true);
          assert.equal(err.reason, 'cooldown');
          assert.equal(err.retryAfterSec, 18);
          assert.equal(err.classified.code, 'RATE_LIMITED');
          assert.equal(err.classified.transient, false);
          return true;
        },
      );
      assert.equal(calls, 1);
      assert.equal(getAllRuns(storage).length, 1);
      const warnLog = logSpy.entries().find((e) => e.event === 'draft_rate_limited');
      assert.ok(warnLog);
      assert.equal(warnLog.reason, 'cooldown');
      assert.equal(warnLog.retryAfterSec, 18);

      // Kalan 18 sn geçince izin verilir
      await fake.advance(18000);
      await service.run({ trigger: 'button' });
      assert.equal(calls, 2);
      assert.equal(getAllRuns(storage).length, 2);
    } finally {
      storage.close();
    }
  });

  it('yeniden başlatma sonrası cooldown storage.lastManualRun üzerinden uygulanır', async () => {
    const fake = createFakeClockAndTimers('2026-12-19T06:00:20.000Z');
    const storage = createBotStorage(':memory:', { now: fake.clock, timeZone: DEFAULT_CONFIG.timezone });
    const logSpy = createLogSpy(fake.clock);
    let calls = 0;

    // Önceki süreçten kalma manuel çalışma: 06:00:00'da bitti.
    const prevId = storage.startRun({ trigger: 'command', startedAt: '2026-12-19T05:59:55.000Z' });
    storage.finishRun(prevId, { status: 'ok', finishedAt: '2026-12-19T06:00:00.000Z' });

    const restartedService = createDraftService({
      storage,
      clock: fake.clock,
      timers: fake.timers,
      config: { ...DEFAULT_CONFIG, manualCooldownMs: 30000 },
      logger: logSpy.logger,
      generate: async () => {
        calls += 1;
        return makeDraft('r');
      },
    });

    try {
      await assert.rejects(
        () => restartedService.run({ trigger: 'command' }),
        (err) => {
          assert.equal(err instanceof RateLimitError, true);
          assert.equal(err.reason, 'cooldown');
          assert.equal(err.retryAfterSec, 10);
          return true;
        },
      );
      assert.equal(calls, 0);
      assert.equal(getAllRuns(storage).length, 1);

      await fake.advance(10000);
      await restartedService.run({ trigger: 'command' });
      assert.equal(calls, 1);
      assert.equal(getAllRuns(storage).length, 2);
    } finally {
      storage.close();
    }
  });

  it('günlük manuel limit dolunca runs artmadan reddedilir; cron ve startup limitten ve cooldown dan muaftır', async () => {
    const fake = createFakeClockAndTimers('2026-12-19T06:00:00.000Z');
    const storage = createBotStorage(':memory:', { now: fake.clock, timeZone: DEFAULT_CONFIG.timezone });
    const logSpy = createLogSpy(fake.clock);
    let calls = 0;

    const service = createDraftService({
      storage,
      clock: fake.clock,
      timers: fake.timers,
      config: { ...DEFAULT_CONFIG, manualCooldownMs: 30000, dailyManualLimit: 2 },
      logger: logSpy.logger,
      generate: async () => {
        calls += 1;
        return makeDraft(String(calls));
      },
    });

    try {
      await service.run({ trigger: 'command' });
      await fake.advance(30000);
      await service.run({ trigger: 'button' });
      assert.equal(getAllRuns(storage).length, 2);

      // Cooldown (06:00:30) içinde VE günlük limit (2/2) doluyken cron ve startup muaftır
      await service.run({ trigger: 'cron' });
      await service.run({ trigger: 'startup' });
      assert.equal(calls, 4);
      assert.equal(getAllRuns(storage).length, 4);

      // Cooldown geçse de günlük limit (2/2) dolu olduğundan manuel istek reddedilir
      await fake.advance(30000);
      await assert.rejects(
        () => service.run({ trigger: 'command' }),
        (err) => {
          assert.equal(err instanceof RateLimitError, true);
          assert.equal(err.reason, 'daily_limit');
          assert.equal(err.limit, 2);
          assert.equal(err.classified.code, 'RATE_LIMITED');
          assert.equal(err.classified.transient, false);
          return true;
        },
      );
      assert.equal(calls, 4);
      assert.equal(getAllRuns(storage).length, 4);
      const limitLog = logSpy.entries().find((e) => e.event === 'draft_rate_limited' && e.reason === 'daily_limit');
      assert.ok(limitLog);
      assert.equal(limitLog.used, 2);
      assert.equal(limitLog.limit, 2);
    } finally {
      storage.close();
    }
  });

  it('config.sourcesPath tanımlıysa generate opsiyonlarına iletilir', async () => {
    const fake = createFakeClockAndTimers('2026-12-19T06:00:00.000Z');
    const storage = createBotStorage(':memory:', { now: fake.clock, timeZone: DEFAULT_CONFIG.timezone });
    const logSpy = createLogSpy(fake.clock);
    let capturedOpts;

    const service = createDraftService({
      storage,
      clock: fake.clock,
      timers: fake.timers,
      config: { ...DEFAULT_CONFIG, sourcesPath: '/tmp/custom-sources.json' },
      logger: logSpy.logger,
      generate: async (opts) => {
        capturedOpts = opts;
        return makeDraft('s');
      },
    });

    try {
      await service.run({ trigger: 'command' });
      assert.equal(capturedOpts.sourcesPath, '/tmp/custom-sources.json');
    } finally {
      storage.close();
    }
  });

  it('safeFinishRun: finishRun hata fırlattığında hardTimer çökmez, ret yolu askıda kalmaz ve onLate yine çağrılır', async () => {
    const fake = createFakeClockAndTimers('2026-12-20T06:00:00.000Z');
    const storage = createBotStorage(':memory:', { now: fake.clock, timeZone: DEFAULT_CONFIG.timezone });
    const logSpy = createLogSpy(fake.clock);
    const origFinishRun = storage.finishRun.bind(storage);
    storage.finishRun = () => {
      throw new Error('sqlite disk full');
    };

    try {
      // 1) Normal !timedOut ret yolu askıda kalmadan reddedilir ve finish_run_failed loglanır
      const failService = createDraftService({
        storage,
        clock: fake.clock,
        timers: fake.timers,
        config: DEFAULT_CONFIG,
        logger: logSpy.logger,
        generate: async () => {
          throw new Error('GEMINI_API_KEY missing');
        },
      });
      await assert.rejects(() => failService.run({ trigger: 'command' }), /GEMINI_API_KEY/);
      assert.equal(failService.isBusy(), false);
      assert.ok(logSpy.entries().some((e) => e.event === 'finish_run_failed'));

      // 2) hardTimer ve geç başarı: finishRun fırlatsa da HardTimeoutError döner ve onLate çağrılır
      const deferred = createDeferred();
      const lateCalls = [];
      const lateService = createDraftService({
        storage,
        clock: fake.clock,
        timers: fake.timers,
        config: DEFAULT_CONFIG,
        logger: logSpy.logger,
        onLate: async (payload) => {
          lateCalls.push(payload);
        },
        generate: () => deferred.promise,
      });

      const timeoutCheck = assert.rejects(
        () => lateService.run({ trigger: 'command' }),
        HardTimeoutError,
      );
      await fake.advance(180000);
      await timeoutCheck;
      assert.equal(lateService.isBusy(), false);

      const lateDraft = makeDraft('lf');
      deferred.resolve(lateDraft);
      await flushMicrotasks();
      await lateService.waitForActive(1000);

      assert.equal(lateCalls.length, 1);
      assert.deepEqual(lateCalls[0].draft, lateDraft);
      assert.ok(logSpy.entries().filter((e) => e.event === 'finish_run_failed').length >= 3);
    } finally {
      storage.finishRun = origFinishRun;
      storage.close();
    }
  });

  it('cron retry öncesinde hasMorningRun true ise attempt 2 atlanır ve loglanır; countManualRunsForDay timezone alır', async () => {
    const fake = createFakeClockAndTimers('2026-12-20T06:00:00.000Z');
    const baseStorage = createBotStorage(':memory:', { now: fake.clock, timeZone: 'UTC' });
    const logSpy = createLogSpy(fake.clock);
    const countArgs = [];
    const origCount = baseStorage.countManualRunsForDay.bind(baseStorage);
    const storageProxy = Object.create(baseStorage);
    storageProxy.countManualRunsForDay = (day, tz) => {
      countArgs.push([day, tz]);
      return origCount(day, tz);
    };

    let calls = 0;
    const service = createDraftService({
      storage: storageProxy,
      clock: fake.clock,
      timers: fake.timers,
      config: { ...DEFAULT_CONFIG, dailyManualLimit: 5, timezone: 'Europe/Istanbul' },
      logger: logSpy.logger,
      generate: async () => {
        calls += 1;
        if (calls === 1) {
          throw Object.assign(new Error('RESOURCE_EXHAUSTED'), { status: 429 });
        }
        return makeDraft('should-not-run');
      },
    });

    try {
      // countManualRunsForDay ikinci argüman olarak timezone alır
      const cmdService = createDraftService({
        storage: storageProxy,
        clock: fake.clock,
        timers: fake.timers,
        config: { ...DEFAULT_CONFIG, dailyManualLimit: 5, timezone: 'Europe/Istanbul' },
        logger: logSpy.logger,
        generate: async () => makeDraft('tz'),
      });
      await cmdService.run({ trigger: 'command' });
      assert.deepEqual(countArgs, [['2026-12-20', 'Europe/Istanbul']]);

      // Cron deneme 1 geçici hata verir; bekleme sırasında startup başarılı sabah çalışması kaydeder.
      const cronPromise = service.run({ trigger: 'cron' });
      const check = assert.rejects(
        () => cronPromise,
        (err) => err?.classified?.code === 'QUOTA',
      );
      await flushMicrotasks();
      assert.equal(calls, 1);

      const startupId = baseStorage.startRun({
        trigger: 'startup',
        startedAt: '2026-12-20T06:01:00.000Z',
      });
      baseStorage.finishRun(startupId, {
        status: 'ok',
        finishedAt: '2026-12-20T06:01:10.000Z',
      });

      await fake.advance(120000);
      await check;

      assert.equal(calls, 1);
      assert.ok(logSpy.entries().some((e) => e.event === 'cron_retry_skipped_already_sent'));
    } finally {
      baseStorage.close();
    }
  });
});
