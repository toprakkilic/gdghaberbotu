import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createEmailChannel } from '../src/channels/emailChannel.js';
import { createChannels } from '../src/channels/index.js';
import { createLogger } from '../src/services/logger.js';
import { renderEmail } from '../src/services/render.js';

const FAKE_API_KEY = 'fake-brevo-key-for-unit-test-only';

const sampleDraft = {
  id: 'a'.repeat(64),
  category: 'ai',
  title: 'Yapay zekâ & geliştirici araçları <2026>',
  summary: 'Yeni sürüm çıktı ve performans %20 arttı.',
  question: 'Bu araç günlük akışınıza girer mi?',
  url: 'https://example.com/haber',
  source: 'Example Tech',
  text: '🤖 *Yapay zekâ & geliştirici araçları <2026>*\nYeni sürüm çıktı.\n🔗 Detaylı bilgi için: https://example.com/haber\n💬 Bu araç günlük akışınıza girer mi?',
};

function createLogSpy() {
  /** @type {string[]} */
  const lines = [];
  return {
    logger: createLogger({
      writer: (line) => lines.push(line),
      errorWriter: (line) => lines.push(line),
      now: () => new Date('2026-12-19T06:00:00.000Z'),
    }),
    raw: () => lines.join('\n'),
    entries: () => lines.map((line) => JSON.parse(line)),
  };
}

describe('createEmailChannel', () => {
  it('Brevo API isteğini doğru URL, method, başlıklar, gövde ve timeout ile gönderir', async () => {
    const calls = [];
    const logSpy = createLogSpy();
    const emailChannel = createEmailChannel({
      apiKey: FAKE_API_KEY,
      from: 'bot@example.org',
      to: ['ekip1@example.org', 'ekip2@example.org'],
      fetchFn: async (url, init) => {
        calls.push({ url, init });
        return new Response(JSON.stringify({ messageId: '<msg-42@brevo.test>' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      },
      logger: logSpy.logger,
    });

    const messageId = await emailChannel.send(sampleDraft);
    const expected = renderEmail(sampleDraft);

    assert.equal(messageId, '<msg-42@brevo.test>');
    assert.equal(calls.length, 1);

    const { url, init } = calls[0];
    assert.equal(url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(init.method, 'POST');
    assert.deepEqual(init.headers, {
      'api-key': FAKE_API_KEY,
      'content-type': 'application/json',
      accept: 'application/json',
    });
    assert.ok(init.signal instanceof AbortSignal);

    const body = JSON.parse(init.body);
    assert.deepEqual(body, {
      sender: { email: 'bot@example.org', name: 'GDG Haber Botu' },
      to: [{ email: 'ekip1@example.org' }, { email: 'ekip2@example.org' }],
      subject: `[GDG Haber] ${sampleDraft.title}`,
      textContent: expected.text,
      htmlContent: expected.html,
    });

    assert.equal(logSpy.entries().length, 1);
    assert.equal(logSpy.entries()[0].event, 'email_sent');
    assert.equal(logSpy.entries()[0].messageId, '<msg-42@brevo.test>');
    assert.equal(logSpy.entries()[0].recipientCount, 2);
    assert.equal(logSpy.raw().includes(FAKE_API_KEY), false);
  });

  it('özel senderName değeri kullanılır ve messageId olmayan 2xx yanıt başarıyla null döner', async () => {
    const calls = [];
    const logSpy = createLogSpy();
    const emailChannel = createEmailChannel({
      apiKey: FAKE_API_KEY,
      from: 'bot@example.org',
      to: ['ekip@example.org'],
      senderName: 'GDG PAU',
      fetchFn: async (url, init) => {
        calls.push({ url, init });
        return new Response(null, { status: 204 });
      },
      logger: logSpy.logger,
    });

    const messageId = await emailChannel.send(sampleDraft);
    assert.equal(messageId, null);

    const body = JSON.parse(calls[0].init.body);
    assert.deepEqual(body.sender, { email: 'bot@example.org', name: 'GDG PAU' });
    assert.equal(logSpy.entries()[0].event, 'email_sent');
    assert.equal(logSpy.entries()[0].messageId, null);
  });

  it('4xx yanıtında anlaşılır hata fırlatır ve api-key hata mesajında/logda yer almaz', async () => {
    const logSpy = createLogSpy();
    const emailChannel = createEmailChannel({
      apiKey: FAKE_API_KEY,
      from: 'bot@example.org',
      to: ['ekip@example.org'],
      fetchFn: async () =>
        new Response(
          JSON.stringify({ code: 'unauthorized', message: `Invalid key ${FAKE_API_KEY}` }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        ),
      logger: logSpy.logger,
    });

    await assert.rejects(
      () => emailChannel.send(sampleDraft),
      (err) => {
        assert.equal(err.status, 401);
        assert.match(err.message, /Brevo API hatası \(401\)/);
        assert.equal(err.message.includes(FAKE_API_KEY), false);
        assert.match(err.message, /\[REDACTED\]/);
        return true;
      },
    );

    assert.equal(logSpy.entries().length, 1);
    assert.equal(logSpy.entries()[0].event, 'email_send_failed');
    assert.equal(logSpy.entries()[0].status, 401);
    assert.equal(logSpy.raw().includes(FAKE_API_KEY), false);
  });

  it('5xx yanıtında uzun gövdeyi kısaltır ve api-key sızdırmaz', async () => {
    const logSpy = createLogSpy();
    const longBody = `Sunucu hatası ${FAKE_API_KEY} ` + 'x'.repeat(300);
    const emailChannel = createEmailChannel({
      apiKey: FAKE_API_KEY,
      from: 'bot@example.org',
      to: ['ekip@example.org'],
      fetchFn: async () => new Response(longBody, { status: 503 }),
      logger: logSpy.logger,
    });

    await assert.rejects(
      () => emailChannel.send(sampleDraft),
      (err) => {
        assert.equal(err.status, 503);
        assert.match(err.message, /^Brevo API hatası \(503\): /);
        assert.match(err.message, /…$/);
        assert.ok(err.message.length < 240);
        assert.equal(err.message.includes(FAKE_API_KEY), false);
        return true;
      },
    );

    assert.equal(logSpy.raw().includes(FAKE_API_KEY), false);
  });

  it('2xx dışı yanıtta res.text() hata verse bile anlaşılır durum hatası fırlatır', async () => {
    const logSpy = createLogSpy();
    const emailChannel = createEmailChannel({
      apiKey: FAKE_API_KEY,
      from: 'bot@example.org',
      to: ['ekip@example.org'],
      fetchFn: async () => ({
        ok: false,
        status: 500,
        text: async () => {
          throw new Error('stream failed');
        },
      }),
      logger: logSpy.logger,
    });

    await assert.rejects(
      () => emailChannel.send(sampleDraft),
      (err) => {
        assert.equal(err.status, 500);
        assert.equal(err.message, 'Brevo API hatası (500)');
        return true;
      },
    );
  });
});

describe('createEmailChannel + createChannels entegrasyonu', () => {
  it('e-posta açıkken broadcast çağırır, telegramOnly çağırmaz (ADR-012)', async () => {
    const logSpy = createLogSpy();
    let fetchCalls = 0;
    let telegramCalls = 0;

    const emailChannel = createEmailChannel({
      apiKey: FAKE_API_KEY,
      from: 'bot@example.org',
      to: ['ekip@example.org'],
      fetchFn: async () => {
        fetchCalls += 1;
        return new Response(JSON.stringify({ messageId: '<msg-99@brevo.test>' }), { status: 201 });
      },
      logger: logSpy.logger,
    });

    const channels = createChannels({
      telegram: {
        send: async () => {
          telegramCalls += 1;
          return { message_id: 1 };
        },
      },
      email: emailChannel,
      logger: logSpy.logger,
    });

    await channels.telegramOnly(sampleDraft, { key: 1 });
    assert.equal(telegramCalls, 1);
    assert.equal(fetchCalls, 0);

    const res = await channels.broadcast(sampleDraft, { key: 2, trigger: 'cron' });
    assert.equal(telegramCalls, 2);
    assert.equal(fetchCalls, 1);
    assert.equal(res.telegram.status, 'fulfilled');
    assert.equal(res.email.status, 'fulfilled');
    assert.equal(res.email.value, '<msg-99@brevo.test>');
  });

  it('e-posta kapalıyken (null) broadcast e-posta göndermez', async () => {
    const logSpy = createLogSpy();
    let telegramCalls = 0;

    const channels = createChannels({
      telegram: {
        send: async () => {
          telegramCalls += 1;
          return { message_id: 2 };
        },
      },
      email: null,
      logger: logSpy.logger,
    });

    const res = await channels.broadcast(sampleDraft, { key: 3, trigger: 'startup' });
    assert.equal(telegramCalls, 1);
    assert.equal(res.telegram.status, 'fulfilled');
    assert.equal('email' in res, false);
  });

  it('broadcast sırasında Brevo 500 dönerse Telegram gönderimi etkilenmez ve api-key loga sızmaz', async () => {
    const logSpy = createLogSpy();
    let telegramCalls = 0;

    const emailChannel = createEmailChannel({
      apiKey: FAKE_API_KEY,
      from: 'bot@example.org',
      to: ['ekip@example.org'],
      fetchFn: async () => new Response(`fail ${FAKE_API_KEY}`, { status: 500 }),
      logger: logSpy.logger,
    });

    const channels = createChannels({
      telegram: {
        send: async () => {
          telegramCalls += 1;
          return { message_id: 3 };
        },
      },
      email: emailChannel,
      logger: logSpy.logger,
    });

    const res = await channels.broadcast(sampleDraft, { key: 4, trigger: 'cron' });
    assert.equal(telegramCalls, 1);
    assert.equal(res.telegram.status, 'fulfilled');
    assert.equal(res.email.status, 'rejected');
    assert.equal(logSpy.raw().includes(FAKE_API_KEY), false);
    assert.ok(logSpy.entries().some((entry) => entry.event === 'channel_send_failed' && entry.channel === 'email'));
  });
});
