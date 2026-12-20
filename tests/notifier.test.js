import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createNotifier } from '../src/services/notifier.js';
import { createLogger } from '../src/services/logger.js';

function createLogSpy() {
  /** @type {string[]} */
  const lines = [];
  return {
    logger: createLogger({
      writer: (line) => lines.push(line),
      errorWriter: (line) => lines.push(line),
      now: () => new Date('2026-12-19T06:00:00.000Z'),
    }),
    entries: () => lines.map((line) => JSON.parse(line)),
  };
}

describe('createNotifier', () => {
  it('classified.userMessage metnini gönderir, ham hata bilgisini göndermez', async () => {
    const sent = [];
    const logSpy = createLogSpy();
    const notifier = createNotifier({
      sendMessage: async (text) => {
        sent.push(text);
      },
      logger: logSpy.logger,
    });

    const ok = await notifier.notifyError({
      code: 'QUOTA',
      transient: true,
      userMessage: '⚠️ Gemini kotası doldu.',
      // @ts-ignore — testte yanlışlıkla ham hata alanı eklenirse bile gönderilmediğini doğrula
      message: 'RAW SECRET ERROR STACK',
    });

    assert.equal(ok, true);
    assert.deepEqual(sent, ['⚠️ Gemini kotası doldu.']);
    assert.equal(logSpy.entries().length, 0);
  });

  it('sendMessage hata fırlatsa da hatayı yutar ve loglar', async () => {
    const logSpy = createLogSpy();
    const notifier = createNotifier({
      sendMessage: async () => {
        throw new Error('chat not found');
      },
      logger: logSpy.logger,
    });

    const ok = await notifier.notifyError({
      code: 'NETWORK',
      transient: true,
      userMessage: '⚠️ Geçici bir bağlantı sorunu oluştu.',
    });

    assert.equal(ok, false);
    assert.equal(logSpy.entries().length, 1);
    assert.equal(logSpy.entries()[0].event, 'notifier_send_failed');
    assert.equal(logSpy.entries()[0].code, 'NETWORK');
    assert.equal(logSpy.entries()[0].error.message, 'chat not found');
  });
});
