import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createBot } from '../src/bot/createBot.js';
import { createCommandHandlers } from '../src/bot/commands.js';
import { createScheduler, shouldRunCatchUp } from '../src/scheduler.js';
import { createBotStorage } from '../src/services/botStorage.js';
import { BusyError, classifyError } from '../src/services/errors.js';
import { createLogger } from '../src/services/logger.js';

function createLogSpy() {
  /** @type {string[]} */
  const lines = [];
  return {
    logger: createLogger({
      writer: (line) => lines.push(line),
      errorWriter: (line) => lines.push(line),
      now: () => new Date('2026-12-19T07:00:00.000Z'),
    }),
    entries: () => lines.map((line) => JSON.parse(line)),
  };
}

function makeCtx() {
  const replies = [];
  return {
    chat: { id: -100555 },
    replies,
    async reply(text, options) {
      replies.push({ text, options });
      return { message_id: replies.length };
    },
  };
}

describe('shouldRunCatchUp', () => {
  const baseConfig = {
    timezone: 'Europe/Istanbul',
    morningStart: '09:00',
    catchUpUntil: '12:00',
    schedule: '*/2 * * * *',
  };

  it('08:59 -> false, 09:00 -> true, 11:59 -> true, 12:00 -> false (Europe/Istanbul)', () => {
    const storage = { hasMorningRun: () => false };

    // Europe/Istanbul UTC+3
    assert.equal(
      shouldRunCatchUp({ now: new Date('2026-12-19T05:59:00.000Z'), config: baseConfig, storage }),
      false,
    );
    assert.equal(
      shouldRunCatchUp({ now: new Date('2026-12-19T06:00:00.000Z'), config: baseConfig, storage }),
      true,
    );
    assert.equal(
      shouldRunCatchUp({ now: new Date('2026-12-19T08:59:00.000Z'), config: baseConfig, storage }),
      true,
    );
    assert.equal(
      shouldRunCatchUp({ now: new Date('2026-12-19T09:00:00.000Z'), config: baseConfig, storage }),
      false,
    );
  });

  it('config.morningStart boşsa schedule yerine varsayılan 09:00 kullanılır', () => {
    const config = { timezone: 'Europe/Istanbul', catchUpUntil: '12:00', schedule: '*/5 * * * *' };
    const storage = { hasMorningRun: () => false };

    assert.equal(
      shouldRunCatchUp({ now: new Date('2026-12-19T05:59:00.000Z'), config, storage }),
      false,
    );
    assert.equal(
      shouldRunCatchUp({ now: new Date('2026-12-19T06:00:00.000Z'), config, storage }),
      true,
    );
  });

  it('10:00 saatinde bugünün cron ok çalışması varsa false', () => {
    const storage = createBotStorage(':memory:', { timeZone: 'Europe/Istanbul' });
    try {
      const id = storage.startRun({ trigger: 'cron', startedAt: '2026-12-19T06:00:00.000Z' });
      storage.finishRun(id, { status: 'ok', finishedAt: '2026-12-19T06:00:20.000Z' });

      assert.equal(
        shouldRunCatchUp({
          now: new Date('2026-12-19T07:00:00.000Z'),
          config: baseConfig,
          storage,
        }),
        false,
      );
    } finally {
      storage.close();
    }
  });

  it('10:00 saatinde yalnızca command çalışması varsa true', () => {
    const storage = createBotStorage(':memory:', { timeZone: 'Europe/Istanbul' });
    try {
      const id = storage.startRun({ trigger: 'command', startedAt: '2026-12-19T06:15:00.000Z' });
      storage.finishRun(id, { status: 'ok', finishedAt: '2026-12-19T06:15:25.000Z' });

      assert.equal(
        shouldRunCatchUp({
          now: new Date('2026-12-19T07:00:00.000Z'),
          config: baseConfig,
          storage,
        }),
        true,
      );
    } finally {
      storage.close();
    }
  });

  it('10:00 saatinde bugün yalnızca cron error çalışması varsa true', () => {
    const storage = createBotStorage(':memory:', { timeZone: 'Europe/Istanbul' });
    try {
      const id = storage.startRun({ trigger: 'cron', startedAt: '2026-12-19T06:00:00.000Z' });
      storage.finishRun(id, {
        status: 'error',
        finishedAt: '2026-12-19T06:00:05.000Z',
        errorCode: 'QUOTA',
        error: '429',
      });

      assert.equal(
        shouldRunCatchUp({
          now: new Date('2026-12-19T07:00:00.000Z'),
          config: baseConfig,
          storage,
        }),
        true,
      );
    } finally {
      storage.close();
    }
  });
});

describe('createScheduler', () => {
  const config = {
    schedule: '0 9 * * *',
    timezone: 'Europe/Istanbul',
    morningStart: '09:00',
    catchUpUntil: '12:00',
  };

  it('cronLib.schedule doğru seçeneklerle çağrılır ve tetiklenince cron + broadcast çalıştırır', async () => {
    const logSpy = createLogSpy();
    const calls = [];
    let scheduledExpr = null;
    let scheduledOptions = null;
    let scheduledFn = null;
    const nextRunDate = new Date('2026-12-20T06:00:00.000Z');
    let stopCalled = 0;
    let destroyCalled = 0;

    const fakeTask = {
      getNextRun: () => nextRunDate,
      stop: () => {
        stopCalled += 1;
      },
      destroy: () => {
        destroyCalled += 1;
      },
    };
    const cronLib = {
      schedule: (expr, fn, opts) => {
        scheduledExpr = expr;
        scheduledFn = fn;
        scheduledOptions = opts;
        return fakeTask;
      },
    };

    const draft = { id: 'draft-cron-1', title: 'Sabah Haberi' };
    const scheduler = createScheduler({
      config,
      storage: { hasMorningRun: () => false },
      draftService: {
        async run(opts) {
          calls.push(['run', opts]);
          return { draft, key: 42, runId: 1 };
        },
      },
      channels: {
        async broadcast(d, meta) {
          calls.push(['broadcast', d, meta]);
        },
      },
      notifier: {
        async notifyError() {
          calls.push(['notify']);
        },
      },
      cronLib,
      logger: logSpy.logger,
    });

    assert.equal(scheduler.getNextRun(), null);
    scheduler.start();

    assert.equal(scheduledExpr, '0 9 * * *');
    assert.deepEqual(scheduledOptions, {
      timezone: 'Europe/Istanbul',
      noOverlap: true,
      name: 'morning-draft',
    });
    assert.equal(scheduler.getNextRun(), nextRunDate);

    await scheduledFn();

    assert.deepEqual(calls, [
      ['run', { trigger: 'cron' }],
      ['broadcast', draft, { key: 42, trigger: 'cron' }],
    ]);

    scheduler.stop();
    assert.equal(stopCalled, 1);
    assert.equal(destroyCalled, 1);
    assert.equal(scheduler.getNextRun(), null);
  });

  it('draftService hatasında notifier.notifyError çağrılır ve süreç düşmez', async () => {
    const logSpy = createLogSpy();
    let scheduledFn = null;
    const notified = [];
    let broadcastCalled = false;

    const apiKeyErr = new Error('GEMINI_API_KEY eksik');
    const expectedClassified = classifyError(apiKeyErr);

    const scheduler = createScheduler({
      config,
      storage: { hasMorningRun: () => false },
      draftService: {
        async run() {
          throw apiKeyErr;
        },
      },
      channels: {
        async broadcast() {
          broadcastCalled = true;
        },
      },
      notifier: {
        async notifyError(classified) {
          notified.push(classified);
          return true;
        },
      },
      cronLib: {
        schedule: (_expr, fn) => {
          scheduledFn = fn;
          return { getNextRun: () => null, stop() {}, destroy() {} };
        },
      },
      logger: logSpy.logger,
    });

    scheduler.start();
    await assert.doesNotReject(() => scheduledFn());

    assert.equal(broadcastCalled, false);
    assert.deepEqual(notified, [expectedClassified]);
    assert.ok(logSpy.entries().some((e) => e.event === 'scheduled_draft_failed' && e.code === 'NO_API_KEY'));
  });

  it('runCatchUpIfNeeded koşul doğruysa startup tetikleyicisiyle çalışır, yanlışsa atlar', async () => {
    const logSpy = createLogSpy();
    const calls = [];
    let hasRun = true;
    const draft = { id: 'draft-startup-1', title: 'Telafi Haberi' };

    const scheduler = createScheduler({
      config,
      storage: { hasMorningRun: () => hasRun },
      draftService: {
        async run(opts) {
          calls.push(['run', opts]);
          return { draft, key: 7, runId: 2 };
        },
      },
      channels: {
        async broadcast(d, meta) {
          calls.push(['broadcast', d, meta]);
        },
      },
      notifier: {
        async notifyError() {
          calls.push(['notify']);
        },
      },
      clock: () => new Date('2026-12-19T07:00:00.000Z'), // 10:00 TRT
      logger: logSpy.logger,
    });

    const skipped = await scheduler.runCatchUpIfNeeded();
    assert.equal(skipped, false);
    assert.equal(calls.length, 0);

    hasRun = false;
    const ran = await scheduler.runCatchUpIfNeeded();
    assert.equal(ran, true);
    assert.deepEqual(calls, [
      ['run', { trigger: 'startup' }],
      ['broadcast', draft, { key: 7, trigger: 'startup' }],
    ]);
  });

  it('channels.broadcast beklenmedik şekilde fırlatsa da hata yutulur ve loglanır', async () => {
    const logSpy = createLogSpy();
    let scheduledFn = null;
    let notified = false;

    const scheduler = createScheduler({
      config,
      storage: { hasMorningRun: () => false },
      draftService: {
        async run() {
          return { draft: { id: 'draft-b-1' }, key: 1, runId: 1 };
        },
      },
      channels: {
        async broadcast() {
          throw new Error('broadcast bug');
        },
      },
      notifier: {
        async notifyError() {
          notified = true;
        },
      },
      cronLib: {
        schedule: (_expr, fn) => {
          scheduledFn = fn;
          return { getNextRun: () => null, stop() {}, destroy() {} };
        },
      },
      logger: logSpy.logger,
    });

    scheduler.start();
    await assert.doesNotReject(() => scheduledFn());

    assert.equal(notified, false);
    assert.ok(logSpy.entries().some((e) => e.event === 'scheduled_broadcast_failed'));
  });

  it('broadcast Telegram reject dönerse scheduled_broadcast_failed loglar ve false döner', async () => {
    const logSpy = createLogSpy();
    const scheduler = createScheduler({
      config: { ...config, channels: { telegram: { enabled: true } } },
      storage: { hasMorningRun: () => false },
      draftService: {
        async run() {
          return { draft: { id: 'draft-rej-1' }, key: 9, runId: 1 };
        },
      },
      channels: {
        async broadcast() {
          return {
            telegram: { status: 'rejected', reason: new Error('telegram 500') },
            email: { status: 'fulfilled', value: 'ok' },
          };
        },
      },
      clock: () => new Date('2026-12-19T07:00:00.000Z'),
      logger: logSpy.logger,
    });

    const ok = await scheduler.runCatchUpIfNeeded();
    assert.equal(ok, false);
    assert.ok(
      logSpy.entries().some(
        (e) =>
          e.event === 'scheduled_broadcast_failed' &&
          e.telegramFailed === true &&
          e.emailFailed === false,
      ),
    );
  });

  it('startup tetikleyicisi BUSY hatası aldığında bildirim göndermez, uyarı loglar ve false döner', async () => {
    const logSpy = createLogSpy();
    let notified = false;
    const busyErr = new BusyError();
    busyErr.classified = classifyError(busyErr);

    const scheduler = createScheduler({
      config,
      storage: { hasMorningRun: () => false },
      draftService: {
        async run() {
          throw busyErr;
        },
      },
      channels: {
        async broadcast() {
          throw new Error('broadcast çağrılmamalı');
        },
      },
      notifier: {
        async notifyError() {
          notified = true;
        },
      },
      clock: () => new Date('2026-12-19T07:00:00.000Z'),
      logger: logSpy.logger,
    });

    const ok = await scheduler.runCatchUpIfNeeded();
    assert.equal(ok, false);
    assert.equal(notified, false);
    assert.ok(logSpy.entries().some((e) => e.level === 'warn' && e.event === 'scheduled_startup_skipped_busy'));
    assert.ok(!logSpy.entries().some((e) => e.event === 'scheduled_draft_failed'));
  });
});

describe('handleDurum ve handleKaynaklar', () => {
  it('handleDurum: kayıt yokken bilgi ve sonraki planlı çalışma zamanını gösterir', async () => {
    const storage = createBotStorage(':memory:', { timeZone: 'Europe/Istanbul' });
    try {
      const ctx = makeCtx();
      const handlers = createCommandHandlers({
        storage,
        scheduler: { getNextRun: () => new Date('2026-12-20T06:00:00.000Z') },
        timezone: 'Europe/Istanbul',
        clock: () => new Date('2026-12-19T07:30:00.000Z'),
      });

      await handlers.handleDurum(ctx);

      assert.equal(ctx.replies.length, 1);
      const { text, options } = ctx.replies[0];
      assert.equal(options.parse_mode, 'HTML');
      assert.equal(options.link_preview_options.is_disabled, true);
      assert.ok(text.includes('Henüz bir çalışma kaydı yok.'));
      assert.ok(text.includes('2026-12-20 09:00'));

      const ctxNoSched = makeCtx();
      const handlersNoSched = createCommandHandlers({
        storage,
        scheduler: null,
        timezone: 'Europe/Istanbul',
      });
      await handlersNoSched.handleDurum(ctxNoSched);
      assert.ok(ctxNoSched.replies[0].text.includes('Planlanmadı'));
    } finally {
      storage.close();
    }
  });

  it('handleDurum: son başarılı çalışmayı kaynak ve token bilgisiyle gösterir', async () => {
    const storage = createBotStorage(':memory:', { timeZone: 'Europe/Istanbul' });
    try {
      const runId = storage.startRun({
        trigger: 'cron',
        attempt: 2,
        startedAt: '2026-12-19T06:02:00.000Z',
      });
      storage.finishRun(runId, {
        status: 'ok',
        finishedAt: '2026-12-19T06:02:20.000Z',
        draftId: 'a'.repeat(64),
        source: 'OpenAI <News> & Blog',
        totalTokens: 1420,
      });

      const ctx = makeCtx();
      const handlers = createCommandHandlers({
        storage,
        scheduler: { getNextRun: () => new Date('2026-12-20T06:00:00.000Z') },
        timezone: 'Europe/Istanbul',
        clock: () => new Date('2026-12-19T07:00:00.000Z'),
      });

      await handlers.handleDurum(ctx);
      const { text } = ctx.replies[0];
      assert.ok(text.includes('2026-12-19 09:02'));
      assert.ok(text.includes('cron'));
      assert.ok(text.includes('2'));
      assert.ok(text.includes('ok'));
      assert.ok(text.includes('OpenAI &lt;News&gt; &amp; Blog'));
      assert.ok(text.includes('1420'));
      assert.ok(text.includes('2026-12-20 09:00'));
    } finally {
      storage.close();
    }
  });

  it('handleDurum: son hatalı çalışmada hata kodu ve güvenli kısaltılmış hata gösterir', async () => {
    const storage = createBotStorage(':memory:', { timeZone: 'Europe/Istanbul' });
    try {
      const fakeKey = 'AIza' + '0'.repeat(16);
      const runId = storage.startRun({
        trigger: 'startup',
        attempt: 1,
        startedAt: '2026-12-19T06:30:00.000Z',
      });
      storage.finishRun(runId, {
        status: 'error',
        finishedAt: '2026-12-19T06:30:03.000Z',
        errorCode: 'NO_API_KEY',
        error: `GEMINI_API_KEY hatası <tag> token=dummy_tok Bearer dummy_b ${fakeKey}`,
      });

      const ctx = makeCtx();
      const handlers = createCommandHandlers({
        storage,
        scheduler: { getNextRun: () => null },
        timezone: 'Europe/Istanbul',
      });

      await handlers.handleDurum(ctx);
      const { text } = ctx.replies[0];
      assert.ok(text.includes('startup'));
      assert.ok(text.includes('error'));
      assert.ok(text.includes('<code>NO_API_KEY</code>'));
      assert.ok(text.includes('&lt;tag&gt;'));
      assert.ok(!text.includes('dummy_tok'));
      assert.ok(!text.includes('dummy_b'));
      assert.ok(!text.includes(fakeKey));
      assert.ok(text.includes('[REDACTED]'));
      assert.ok(text.includes('Planlanmadı'));
    } finally {
      storage.close();
    }
  });

  it('handleKaynaklar: kaynakları kategoriye göre gruplar ve HTML escape uygular', async () => {
    const ctx = makeCtx();
    const handlers = createCommandHandlers({
      loadSourcesFn: async () => [
        { name: 'Career <One>', url: 'https://example.com/career?a=1&b=2', category: 'career', weight: 1 },
        { name: 'OpenAI & Co', url: 'https://example.com/ai', category: 'ai', weight: 1.2 },
        { name: 'Dev Blog', url: 'https://example.com/dev', category: 'dev', weight: 1 },
        { name: 'IGN News', url: 'https://example.com/game', category: 'gaming', weight: 0.9 },
      ],
    });

    await handlers.handleKaynaklar(ctx);

    assert.equal(ctx.replies.length, 1);
    const { text, options } = ctx.replies[0];
    assert.equal(options.parse_mode, 'HTML');
    assert.equal(options.link_preview_options.is_disabled, true);

    const aiIdx = text.indexOf('🤖 <b>Yapay Zekâ (ai)</b>');
    const devIdx = text.indexOf('💻 <b>Yazılım (dev)</b>');
    const gameIdx = text.indexOf('🎮 <b>Oyun (gaming)</b>');
    const careerIdx = text.indexOf('🎓 <b>Kariyer (career)</b>');
    assert.ok(aiIdx >= 0 && aiIdx < devIdx && devIdx < gameIdx && gameIdx < careerIdx);
    assert.ok(text.includes('OpenAI &amp; Co'));
    assert.ok(text.includes('Career &lt;One&gt;'));
    assert.ok(text.includes('https://example.com/career?a=1&amp;b=2'));
  });

  it('handleKaynaklar: hata durumunda loglar ve kısa Türkçe mesaj döner', async () => {
    const logSpy = createLogSpy();
    const ctx = makeCtx();
    const handlers = createCommandHandlers({
      loadSourcesFn: async () => {
        throw new Error('ENOENT secret path /etc/foo');
      },
      logger: logSpy.logger,
    });

    await handlers.handleKaynaklar(ctx);

    assert.equal(ctx.replies.length, 1);
    assert.ok(!ctx.replies[0].text.includes('ENOENT'));
    assert.ok(ctx.replies[0].text.includes('Kaynak listesi'));
    assert.equal(ctx.replies[0].options.link_preview_options.is_disabled, true);
    assert.ok(logSpy.entries().some((e) => e.event === 'kaynaklar_command_failed'));
  });

  it('createBot /durum ve /kaynaklar komutlarını bağlar', () => {
    const storage = createBotStorage(':memory:', { timeZone: 'Europe/Istanbul' });
    const logSpy = createLogSpy();
    try {
      const bot = createBot({
        config: {
          telegramBotToken: '123456:fake-token',
          telegramChatId: '-100555',
          timezone: 'Europe/Istanbul',
          isProduction: false,
        },
        logger: logSpy.logger,
        storage,
        scheduler: { getNextRun: () => null },
        loadSourcesFn: async () => [],
      });
      assert.ok(bot);
    } finally {
      storage.close();
    }
  });
});
