import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildConfig } from '../src/config/index.js';
import { createLogger, redactSecrets } from '../src/services/logger.js';

const BASE_FILE_CONFIG = {
  schedule: '0 9 * * *',
  morningStart: '09:00',
  timezone: 'Europe/Istanbul',
  slowNoticeMs: 45000,
  hardTimeoutMs: 180000,
  catchUpUntil: '12:00',
  retryDelayMs: 120000,
  channels: {
    telegram: { enabled: true },
    email: { enabled: false, to: [], from: '' },
  },
};

describe('Config (buildConfig)', () => {
  it('TELEGRAM_BOT_TOKEN eksikse anlaşılır Türkçe hata fırlatır', () => {
    assert.throws(
      () => buildConfig({ env: {}, fileConfig: BASE_FILE_CONFIG }),
      /TELEGRAM_BOT_TOKEN eksik/,
    );
  });

  it('TELEGRAM_CHAT_ID boşsa idOnlyMode true olur', () => {
    const cfg = buildConfig({
      env: { TELEGRAM_BOT_TOKEN: 'dummy-token' },
      fileConfig: BASE_FILE_CONFIG,
    });
    assert.equal(cfg.idOnlyMode, true);
    assert.equal(cfg.dbPath, path.resolve('./storage/haber-botu.sqlite'));
  });

  it('SCHEDULE_OVERRIDE verilmişse schedule değerini ezer', () => {
    const cfg = buildConfig({
      env: {
        TELEGRAM_BOT_TOKEN: 'dummy-token',
        TELEGRAM_CHAT_ID: '-100123456',
        SCHEDULE_OVERRIDE: '*/2 * * * *',
      },
      fileConfig: BASE_FILE_CONFIG,
    });
    assert.equal(cfg.schedule, '*/2 * * * *');
    assert.equal(cfg.scheduleOverridden, true);
    assert.equal(cfg.idOnlyMode, false);
  });

  it('dönen nesne ve iç içe nesneler donmuştur (deep freeze)', () => {
    const cfg = buildConfig({
      env: { TELEGRAM_BOT_TOKEN: 'dummy-token' },
      fileConfig: BASE_FILE_CONFIG,
    });
    assert.equal(Object.isFrozen(cfg), true);
    assert.equal(Object.isFrozen(cfg.channels), true);
    assert.equal(Object.isFrozen(cfg.channels.email), true);
    assert.equal(Object.isFrozen(cfg.channels.email.to), true);
    assert.throws(() => {
      // @ts-expect-error test immutability
      cfg.schedule = '0 10 * * *';
    }, TypeError);
  });

  it('e-posta açık ama zorunlu ayarlar eksikse kapalı sayılır ve uyarı ekler', () => {
    const cfg = buildConfig({
      env: { TELEGRAM_BOT_TOKEN: 'dummy-token' },
      fileConfig: {
        ...BASE_FILE_CONFIG,
        channels: {
          telegram: { enabled: true },
          email: { enabled: true, to: [], from: '' },
        },
      },
    });
    assert.equal(cfg.channels.email.enabled, false);
    assert.equal(cfg.warnings.length, 1);
    assert.match(cfg.warnings[0], /BREVO_API_KEY/);
  });

  it('manualCooldownMs, dailyManualLimit, telegramAdminIds ve sourcesPath varsayılanlarını ve override değerlerini uygular', () => {
    const defaults = buildConfig({
      env: { TELEGRAM_BOT_TOKEN: 'dummy-token' },
      fileConfig: BASE_FILE_CONFIG,
    });
    assert.equal(defaults.manualCooldownMs, 30000);
    assert.equal(defaults.dailyManualLimit, 15);
    assert.deepEqual(defaults.telegramAdminIds, []);
    assert.equal(Object.isFrozen(defaults.telegramAdminIds), true);
    assert.equal(defaults.sourcesPath, path.resolve('./storage/sources.json'));

    // DB_PATH değişirse varsayılan sourcesPath aynı klasörü izler; 0 değeri korunur.
    const fromDbDir = buildConfig({
      env: {
        TELEGRAM_BOT_TOKEN: 'dummy-token',
        DB_PATH: './custom-data/bot.sqlite',
        TELEGRAM_ADMIN_IDS: ' 123 , , 456 , ',
      },
      fileConfig: {
        ...BASE_FILE_CONFIG,
        manualCooldownMs: 0,
        dailyManualLimit: 0,
      },
    });
    assert.equal(fromDbDir.manualCooldownMs, 0);
    assert.equal(fromDbDir.dailyManualLimit, 0);
    assert.deepEqual(fromDbDir.telegramAdminIds, ['123', '456']);
    assert.equal(Object.isFrozen(fromDbDir.telegramAdminIds), true);
    assert.equal(fromDbDir.sourcesPath, path.resolve('./custom-data/sources.json'));

    // SOURCES_PATH ve geçersiz sayısal değerler
    const overridden = buildConfig({
      env: {
        TELEGRAM_BOT_TOKEN: 'dummy-token',
        DB_PATH: './custom-data/bot.sqlite',
        SOURCES_PATH: './other/my-sources.json',
      },
      fileConfig: {
        ...BASE_FILE_CONFIG,
        manualCooldownMs: -5,
        dailyManualLimit: Number.NaN,
      },
    });
    assert.equal(overridden.manualCooldownMs, 30000);
    assert.equal(overridden.dailyManualLimit, 15);
    assert.equal(overridden.sourcesPath, path.resolve('./other/my-sources.json'));
  });

  it('DB_PATH=:memory: için path.resolve atlar ve varsayılan sourcesPath ./storage/sources.json olur', () => {
    const cfg = buildConfig({
      env: { TELEGRAM_BOT_TOKEN: 'dummy-token', DB_PATH: ':memory:' },
      fileConfig: BASE_FILE_CONFIG,
    });
    assert.equal(cfg.dbPath, ':memory:');
    assert.equal(cfg.sourcesPath, path.resolve('./storage/sources.json'));
  });

  it('channels.telegram.enabled: false bayrağını korur', () => {
    const cfg = buildConfig({
      env: { TELEGRAM_BOT_TOKEN: 'dummy-token' },
      fileConfig: {
        ...BASE_FILE_CONFIG,
        channels: {
          telegram: { enabled: false },
          email: { enabled: false, to: [], from: '' },
        },
      },
    });
    assert.equal(cfg.channels.telegram.enabled, false);
  });

  it('geçersiz schedule, timezone, HH:MM, sıra veya süre değerlerinde Türkçe hata fırlatır', () => {
    assert.throws(
      () =>
        buildConfig({
          env: { TELEGRAM_BOT_TOKEN: 'dummy-token', SCHEDULE_OVERRIDE: 'invalid cron' },
          fileConfig: BASE_FILE_CONFIG,
        }),
      /Geçersiz cron zamanlama ifadesi/,
    );
    assert.throws(
      () =>
        buildConfig({
          env: { TELEGRAM_BOT_TOKEN: 'dummy-token' },
          fileConfig: { ...BASE_FILE_CONFIG, timezone: 'Mars/Olympus_Mons' },
        }),
      /Geçersiz saat dilimi/,
    );
    assert.throws(
      () =>
        buildConfig({
          env: { TELEGRAM_BOT_TOKEN: 'dummy-token' },
          fileConfig: { ...BASE_FILE_CONFIG, morningStart: '25:00' },
        }),
      /morningStart/,
    );
    assert.throws(
      () =>
        buildConfig({
          env: { TELEGRAM_BOT_TOKEN: 'dummy-token' },
          fileConfig: { ...BASE_FILE_CONFIG, catchUpUntil: '9:00' },
        }),
      /catchUpUntil/,
    );
    assert.throws(
      () =>
        buildConfig({
          env: { TELEGRAM_BOT_TOKEN: 'dummy-token' },
          fileConfig: { ...BASE_FILE_CONFIG, morningStart: '12:00', catchUpUntil: '09:00' },
        }),
      /küçük olmalıdır/,
    );
    for (const field of ['slowNoticeMs', 'hardTimeoutMs', 'retryDelayMs']) {
      assert.throws(
        () =>
          buildConfig({
            env: { TELEGRAM_BOT_TOKEN: 'dummy-token' },
            fileConfig: { ...BASE_FILE_CONFIG, [field]: -10 },
          }),
        new RegExp(`${field} pozitif bir sayı`),
      );
      assert.throws(
        () =>
          buildConfig({
            env: { TELEGRAM_BOT_TOKEN: 'dummy-token' },
            fileConfig: { ...BASE_FILE_CONFIG, [field]: 0 },
          }),
        new RegExp(`${field} pozitif bir sayı`),
      );
    }

    // Eksik süre alanları varsayılana düşmelidir.
    const withoutDurations = buildConfig({
      env: { TELEGRAM_BOT_TOKEN: 'dummy-token' },
      fileConfig: {
        schedule: '0 9 * * *',
        morningStart: '09:00',
        catchUpUntil: '12:00',
        timezone: 'Europe/Istanbul',
      },
    });
    assert.equal(withoutDurations.slowNoticeMs, 45000);
    assert.equal(withoutDurations.hardTimeoutMs, 180000);
    assert.equal(withoutDurations.retryDelayMs, 120000);
  });
});

describe('Logger (createLogger)', () => {
  it('tek satır JSON üretir, Error serileştirir ve gizli alanları maskeler', () => {
    const lines = [];
    const logger = createLogger({
      writer: (line) => lines.push(line),
      errorWriter: (line) => lines.push(line),
      now: () => new Date('2026-12-19T06:00:00.000Z'),
    });

    const err = Object.assign(new Error('kota'), { status: 429, code: 'QUOTA' });
    logger.error('test_event', { error: err, apiKey: 'gizli', token: 'gizli2', ok: true });

    assert.equal(lines.length, 1);
    const parsed = JSON.parse(lines[0]);
    assert.equal(parsed.ts, '2026-12-19T06:00:00.000Z');
    assert.equal(parsed.level, 'error');
    assert.equal(parsed.event, 'test_event');
    assert.equal(parsed.error.message, 'kota');
    assert.equal(parsed.error.status, 429);
    assert.equal(parsed.apiKey, '[REDACTED]');
    assert.equal(parsed.token, '[REDACTED]');
    assert.equal(parsed.ok, true);
  });

  it('redactSecrets Bearer, api_key, xkeysib, AIza, sorgu parametresi ve Telegram bot tokenlarını maskeler', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.sig';
    assert.equal(
      redactSecrets(`Authorization: Bearer ${jwt}`),
      'Authorization: Bearer [REDACTED]',
    );
    assert.equal(
      redactSecrets(`{"Authorization": "Bearer ${jwt}"}`),
      '{"Authorization": "Bearer [REDACTED]"}',
    );
    assert.equal(redactSecrets('{"api_key":"super-secret-value"}'), '{"api_key":"[REDACTED]"}');
    assert.equal(redactSecrets('Brevo key xkeysib-abcdef123456_XYZ-789 failed'), 'Brevo key [REDACTED] failed');
    const googleKey = 'AIza' + 'AbCdEf1234567890';
    assert.equal(redactSecrets(`key=${googleKey}`), 'key=[REDACTED]');
    assert.equal(
      redactSecrets('https://example.com/feed?key=mysecret&foo=bar&api-key=other&token=tok9'),
      'https://example.com/feed?key=[REDACTED]&foo=bar&api-key=[REDACTED]&token=[REDACTED]',
    );
    const botToken = '123456789:ABCdefGHIjklMNOpqrsTUVwxyz';
    assert.equal(
      redactSecrets(`https://api.telegram.org/bot${botToken}/sendMessage`),
      'https://api.telegram.org/bot[REDACTED]/sendMessage',
    );
  });

  it('döngüsel nesnelerde [Circular] döndürür, Error.message ve cause alanlarını maskeler', () => {
    const lines = [];
    const logger = createLogger({
      writer: (line) => lines.push(line),
      errorWriter: (line) => lines.push(line),
      now: () => new Date('2026-12-20T09:00:00.000Z'),
    });

    /** @type {any} */
    const cyclic = { label: 'node' };
    cyclic.self = cyclic;

    const cause = Object.assign(new Error('Authorization: Bearer eyJsecret.payload.sig'), {
      code: 'ECONNRESET',
      status: 503,
    });
    const err = new Error('request to https://api.telegram.org/bot123456:ABCdefGHIjklMNOpqrsTUV/getMe failed', {
      cause,
    });
    const shared = { note: 'xkeysib-12345abc' };

    logger.error('cycle_test', { cyclic, err, a: shared, b: shared });

    assert.equal(lines.length, 1);
    const parsed = JSON.parse(lines[0]);
    assert.equal(parsed.cyclic.label, 'node');
    assert.equal(parsed.cyclic.self, '[Circular]');
    assert.equal(
      parsed.err.message,
      'request to https://api.telegram.org/bot[REDACTED]/getMe failed',
    );
    assert.deepEqual(parsed.err.cause, {
      name: 'Error',
      message: 'Authorization: Bearer [REDACTED]',
      code: 'ECONNRESET',
      status: 503,
    });
    assert.equal(parsed.a.note, '[REDACTED]');
    assert.equal(parsed.b.note, '[REDACTED]');
  });
});
