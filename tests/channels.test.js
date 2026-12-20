import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createChannels } from '../src/channels/index.js';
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

describe('createChannels', () => {
  it('broadcast hem Telegram hem e-posta kanalına gönderir', async () => {
    const calls = [];
    const logSpy = createLogSpy();
    const draft = { id: 'draft-1', title: 'Test' };
    const meta = { key: 12 };

    const channels = createChannels({
      telegram: {
        send: async (d, m) => {
          calls.push(['telegram', d, m]);
          return { messageId: 99 };
        },
      },
      email: {
        send: async (d, m) => {
          calls.push(['email', d, m]);
          return { id: 'mail-1' };
        },
      },
      logger: logSpy.logger,
    });

    const result = await channels.broadcast(draft, meta);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], ['telegram', draft, meta]);
    assert.deepEqual(calls[1], ['email', draft, meta]);
    assert.equal(result.telegram.status, 'fulfilled');
    assert.deepEqual(result.telegram.value, { messageId: 99 });
    assert.equal(result.email.status, 'fulfilled');
    assert.deepEqual(result.email.value, { id: 'mail-1' });
    assert.equal(logSpy.entries().length, 0);
  });

  it('Telegram hatası e-posta gönderimini engellemez ve loglanır', async () => {
    const logSpy = createLogSpy();
    let emailSent = false;

    const channels = createChannels({
      telegram: {
        send: async () => {
          throw new Error('telegram down');
        },
      },
      email: {
        send: async () => {
          emailSent = true;
          return { ok: true };
        },
      },
      logger: logSpy.logger,
    });

    const result = await channels.broadcast({ id: 'draft-2' }, { key: 13 });
    assert.equal(emailSent, true);
    assert.equal(result.telegram.status, 'rejected');
    assert.equal(result.email.status, 'fulfilled');
    assert.equal(logSpy.entries().length, 1);
    assert.equal(logSpy.entries()[0].event, 'channel_send_failed');
    assert.equal(logSpy.entries()[0].channel, 'telegram');
  });

  it('email = null iken broadcast yalnızca Telegram kanalını çağırır', async () => {
    const logSpy = createLogSpy();
    let telegramCalls = 0;

    const channels = createChannels({
      telegram: {
        send: async () => {
          telegramCalls += 1;
          return { messageId: 7 };
        },
      },
      email: null,
      logger: logSpy.logger,
    });

    const result = await channels.broadcast({ id: 'draft-3' });
    assert.equal(telegramCalls, 1);
    assert.equal(result.telegram.status, 'fulfilled');
    assert.equal('email' in result, false);
  });

  it('telegramOnly e-posta kanalına göndermez (ADR-012)', async () => {
    const logSpy = createLogSpy();
    let telegramCalls = 0;
    let emailCalls = 0;

    const channels = createChannels({
      telegram: {
        send: async (d, m) => {
          telegramCalls += 1;
          return { d, m };
        },
      },
      email: {
        send: async () => {
          emailCalls += 1;
        },
      },
      logger: logSpy.logger,
    });

    const draft = { id: 'draft-4' };
    const meta = { key: 14 };
    const res = await channels.telegramOnly(draft, meta);

    assert.equal(telegramCalls, 1);
    assert.equal(emailCalls, 0);
    assert.deepEqual(res, { d: draft, m: meta });
  });

  it('telegram = null iken broadcast yalnızca e-posta kanalına gönderir, telegramOnly null döner', async () => {
    const logSpy = createLogSpy();
    let emailCalls = 0;

    const channels = createChannels({
      telegram: null,
      email: {
        send: async () => {
          emailCalls += 1;
          return { id: 'mail-only' };
        },
      },
      logger: logSpy.logger,
    });

    const result = await channels.broadcast({ id: 'draft-5' }, { key: 15 });
    assert.equal(emailCalls, 1);
    assert.equal('telegram' in result, false);
    assert.equal(result.email?.status, 'fulfilled');
    assert.equal(await channels.telegramOnly({ id: 'draft-5' }), null);
  });
});
