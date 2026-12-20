import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createBot } from '../src/bot/createBot.js';
import { BOT_COMMANDS, createCommandHandlers } from '../src/bot/commands.js';
import { createBotStorage } from '../src/services/botStorage.js';
import { createLogger } from '../src/services/logger.js';

function createLogSpy() {
  /** @type {string[]} */
  const lines = [];
  return {
    logger: createLogger({
      writer: (line) => lines.push(line),
      errorWriter: (line) => lines.push(line),
      now: () => new Date('2026-12-20T09:00:00.000Z'),
    }),
    entries: () => lines.map((line) => JSON.parse(line)),
  };
}

function makeCtx(text = '') {
  const replies = [];
  const edits = [];
  return {
    chat: { id: -100555 },
    from: { id: 123 },
    message: { text },
    api: {
      async editMessageText(chatId, messageId, html, options) {
        edits.push({ chatId, messageId, html, options });
        return { message_id: messageId };
      },
    },
    replies,
    edits,
    async reply(replyText, options) {
      replies.push({ text: replyText, options });
      return { chat: { id: -100555 }, message_id: replies.length };
    },
  };
}

function makeFakeChannel() {
  const sent = [];
  const edits = [];
  return {
    sent,
    edits,
    async sendRaw(text, options) {
      sent.push({ text, options });
      return { chat: { id: -100555 }, message_id: 100 + sent.length };
    },
    async editMessage(chatId, messageId, html, options) {
      edits.push({ chatId, messageId, html, options });
      return { message_id: messageId };
    },
  };
}

describe('kaynak yönetim komutları ve /durum manuel kullanım', () => {
  it('/kaynak_ekle normal üyeyi reddeder ve add çağırmaz', async () => {
    let added = false;
    const ctx = makeCtx('/kaynak_ekle dev https://example.com/rss.xml Örnek');
    const handlers = createCommandHandlers({
      sourcesService: {
        async add() {
          added = true;
        },
      },
      checkAdmin: async () => false,
    });

    await handlers.handleKaynakEkle(ctx);

    assert.equal(added, false);
    assert.equal(ctx.replies.length, 1);
    assert.equal(ctx.replies[0].text, '⛔ Bu komut yalnızca grup yöneticilerine açıktır.');
  });

  it('/kaynak_ekle eksik argümanda HTML kullanım rehberi gösterir', async () => {
    const ctx = makeCtx('/kaynak_ekle dev https://example.com/rss.xml');
    const handlers = createCommandHandlers({
      sourcesService: { async add() {} },
      checkAdmin: async () => true,
    });

    await handlers.handleKaynakEkle(ctx);

    assert.equal(ctx.replies.length, 1);
    const { text, options } = ctx.replies[0];
    assert.equal(options.parse_mode, 'HTML');
    assert.equal(options.link_preview_options.is_disabled, true);
    assert.ok(text.includes('/kaynak_ekle dev https://example.com/rss.xml Örnek Blog'));
    assert.ok(text.includes('<code>ai</code> (Yapay Zekâ)'));
    assert.ok(text.includes('<code>dev</code> (Yazılım)'));
    assert.ok(text.includes('<code>gaming</code> (Oyun)'));
    assert.ok(text.includes('<code>career</code> (Kariyer)'));
    assert.ok(text.includes('yazılım'));
  });

  it('/kaynak_ekle yönetici için yer tutucu gönderir ve başarı mesajıyla günceller', async () => {
    const channel = makeFakeChannel();
    const ctx = makeCtx('/kaynak_ekle@gdg_bot dev https://example.com/rss.xml Örnek <Blog> & Co');
    let captured = null;

    const handlers = createCommandHandlers({
      telegramChannel: channel,
      sourcesService: {
        async add(input) {
          captured = input;
          return {
            source: { name: input.name, url: input.url, category: input.category, weight: 1.0 },
            itemCount: 12,
            total: 9,
          };
        },
      },
      checkAdmin: async () => true,
    });

    await handlers.handleKaynakEkle(ctx);

    assert.deepEqual(captured, {
      category: 'dev',
      url: 'https://example.com/rss.xml',
      name: 'Örnek <Blog> & Co',
    });
    assert.equal(channel.sent.length, 1);
    assert.equal(channel.sent[0].text, '⏳ Kaynak doğrulanıyor…');
    assert.equal(channel.edits.length, 1);
    assert.equal(
      channel.edits[0].html,
      '✅ Kaynak eklendi: <b>Örnek &lt;Blog&gt; &amp; Co</b> (dev, 12 haber bulundu, toplam 9 kaynak)',
    );
  });

  it('/kaynak_ekle hata durumunda yer tutucuyu güvenli Türkçe hata ile günceller', async () => {
    const logSpy = createLogSpy();
    const channel = makeFakeChannel();
    const ctx = makeCtx('/kaynak_ekle dev https://example.com/bad.xml Kötü <Feed>');

    const handlers = createCommandHandlers({
      telegramChannel: channel,
      sourcesService: {
        async add() {
          throw new Error('RSS kaynağı doğrulanamadı: <500> token=secret123');
        },
      },
      checkAdmin: async () => true,
      logger: logSpy.logger,
    });

    await handlers.handleKaynakEkle(ctx);

    assert.equal(channel.edits.length, 1);
    assert.ok(channel.edits[0].html.includes('RSS kaynağı doğrulanamadı: &lt;500&gt;'));
    assert.ok(!channel.edits[0].html.includes('secret123'));
  });

  it('/kaynak_sil normal üyeyi reddeder; yönetici için boş argüman, başarı ve hatayı işler', async () => {
    const logSpy = createLogSpy();
    let removeCalled = 0;

    const handlersMember = createCommandHandlers({
      sourcesService: {
        async remove() {
          removeCalled += 1;
        },
      },
      checkAdmin: async () => false,
    });
    const memberCtx = makeCtx('/kaynak_sil OpenAI News');
    await handlersMember.handleKaynakSil(memberCtx);
    assert.equal(removeCalled, 0);
    assert.equal(memberCtx.replies[0].text, '⛔ Bu komut yalnızca grup yöneticilerine açıktır.');

    const handlersAdmin = createCommandHandlers({
      sourcesService: {
        async remove(id) {
          if (id === 'Yok') {
            throw new Error('Kaynak bulunamadı: <Yok>');
          }
          return { removed: { name: 'OpenAI & News' }, total: 4 };
        },
      },
      checkAdmin: async () => true,
      logger: logSpy.logger,
    });

    const emptyCtx = makeCtx('/kaynak_sil@gdg_bot   ');
    await handlersAdmin.handleKaynakSil(emptyCtx);
    assert.ok(emptyCtx.replies[0].text.includes('/kaynak_sil &lt;Kaynak Adı veya URL&gt;'));

    const okCtx = makeCtx('/kaynak_sil OpenAI & News');
    await handlersAdmin.handleKaynakSil(okCtx);
    assert.equal(
      okCtx.replies[0].text,
      '🗑️ Kaynak silindi: <b>OpenAI &amp; News</b> (kalan 4 kaynak)',
    );
    assert.equal(okCtx.replies[0].options.parse_mode, 'HTML');
    assert.equal(okCtx.replies[0].options.link_preview_options.is_disabled, true);

    const errCtx = makeCtx('/kaynak_sil Yok');
    await handlersAdmin.handleKaynakSil(errCtx);
    assert.ok(errCtx.replies[0].text.includes('Kaynak bulunamadı: &lt;Yok&gt;'));
  });

  it('/kaynak_test herkese açıktır, eşzamanlı kilit uygular ve uzun listeyi 4096 altında kırpar', async () => {
    const channel = makeFakeChannel();
    let releaseTest;
    let testCalls = 0;

    const manyStats = Array.from({ length: 120 }, (_, i) => ({
      name: `Kaynak ${i + 1} - Teknoloji ve Yazılım Haberleri <Test>`,
      ok: i >= 2,
      count: i + 1,
      error: i < 2 ? 'HTTP 503 Service Unavailable' : undefined,
    }));

    const handlers = createCommandHandlers({
      telegramChannel: channel,
      checkAdmin: async () => false,
      sourcesService: {
        testAll: () =>
          new Promise((resolve) => {
            testCalls += 1;
            releaseTest = () => resolve({ items: [], errors: [], sourceStats: manyStats });
          }),
      },
    });

    const ctx1 = makeCtx('/kaynak_test');
    const ctx2 = makeCtx('/kaynak_test');

    const firstPromise = handlers.handleKaynakTest(ctx1);
    await new Promise((r) => setImmediate(r));
    await handlers.handleKaynakTest(ctx2);

    assert.equal(testCalls, 1);
    assert.equal(ctx2.replies.length, 1);
    assert.equal(ctx2.replies[0].text, '⏳ Kaynak testi zaten devam ediyor, lütfen bekleyin.');

    releaseTest();
    await firstPromise;

    assert.equal(channel.sent[0].text, '⏳ Kaynaklar test ediliyor…');
    assert.equal(channel.edits.length, 1);
    const summary = channel.edits[0].html;
    assert.ok(summary.includes('118/120 kaynak çalışıyor'));
    assert.ok(summary.includes('❌ <b>Kaynak 1'));
    assert.ok(summary.includes('&lt;Test&gt;'));
    assert.ok(summary.includes('kaynak daha'));
    assert.ok(summary.length <= 4096);

    // Kilit serbest bırakıldığı için ikinci test tekrar çalışabilir.
    const thirdPromise = handlers.handleKaynakTest(makeCtx('/kaynak_test'));
    await new Promise((r) => setImmediate(r));
    assert.equal(testCalls, 2);
    releaseTest();
    await thirdPromise;
  });

  it('/kaynaklar sourcesService verildiğinde sourcesService.list() kullanır', async () => {
    const ctx = makeCtx('/kaynaklar');
    let serviceListCalled = false;
    let fallbackCalled = false;

    const handlers = createCommandHandlers({
      sourcesService: {
        async list() {
          serviceListCalled = true;
          return [{ name: 'Dinamik Kaynak', url: 'https://dyn.example/rss', category: 'ai', weight: 1 }];
        },
      },
      loadSourcesFn: async () => {
        fallbackCalled = true;
        return [];
      },
    });

    await handlers.handleKaynaklar(ctx);

    assert.equal(serviceListCalled, true);
    assert.equal(fallbackCalled, false);
    assert.ok(ctx.replies[0].text.includes('🤖 <b>Yapay Zekâ (ai)</b>'));
    assert.ok(ctx.replies[0].text.includes('Dinamik Kaynak'));
  });

  it('/kaynaklar 4000 karakteri aşan listeyi birden fazla mesaja böler ve güvensiz href üretmez', async () => {
    const ctx = makeCtx('/kaynaklar');
    const manySources = Array.from({ length: 85 }, (_, i) => ({
      name: `Kaynak ${i + 1} - Teknoloji ve Yazılım Haberleri`,
      url:
        i === 0
          ? 'javascript:alert(1)'
          : `https://example.com/feeds/teknoloji-yazilim-haber-${i + 1}/rss.xml`,
      category: 'dev',
      weight: 1,
    }));

    const handlers = createCommandHandlers({
      sourcesService: {
        async list() {
          return manySources;
        },
      },
    });

    await handlers.handleKaynaklar(ctx);

    assert.ok(ctx.replies.length >= 2);
    for (const reply of ctx.replies) {
      assert.ok(reply.text.length <= 4000, `Mesaj uzunluğu 4000 sınırını aştı: ${reply.text.length}`);
      assert.equal(reply.options.parse_mode, 'HTML');
      assert.equal(reply.options.link_preview_options.is_disabled, true);
    }
    const combined = ctx.replies.map((r) => r.text).join('\n');
    assert.ok(!combined.includes('javascript:alert(1)'));
    assert.ok(combined.includes('• Kaynak 1 - Teknoloji ve Yazılım Haberleri'));
    assert.ok(combined.includes('Kaynak 85 - Teknoloji ve Yazılım Haberleri'));
  });

  it('/durum dailyManualLimit > 0 iken bugünkü manuel kullanım (X / Y) satırını gösterir', async () => {
    const storage = createBotStorage(':memory:', { timeZone: 'Europe/Istanbul' });
    try {
      // Bugün (2026-12-20 TRT) 2 manuel çalışma, 1 RATE_LIMITED (sayılmamalı), 1 cron (sayılmamalı)
      const r1 = storage.startRun({ trigger: 'command', startedAt: '2026-12-20T06:00:00.000Z' });
      storage.finishRun(r1, { status: 'ok', finishedAt: '2026-12-20T06:00:10.000Z' });

      const r2 = storage.startRun({ trigger: 'button', startedAt: '2026-12-20T07:00:00.000Z' });
      storage.finishRun(r2, { status: 'error', errorCode: 'QUOTA', finishedAt: '2026-12-20T07:00:05.000Z' });

      const r3 = storage.startRun({ trigger: 'command', startedAt: '2026-12-20T07:01:00.000Z' });
      storage.finishRun(r3, { status: 'error', errorCode: 'RATE_LIMITED', finishedAt: '2026-12-20T07:01:01.000Z' });

      const r4 = storage.startRun({ trigger: 'cron', startedAt: '2026-12-20T06:00:00.000Z' });
      storage.finishRun(r4, { status: 'ok', finishedAt: '2026-12-20T06:00:15.000Z' });

      const ctx = makeCtx('/durum');
      const handlers = createCommandHandlers({
        config: { dailyManualLimit: 15, timezone: 'Europe/Istanbul' },
        storage,
        clock: () => new Date('2026-12-20T08:00:00.000Z'),
      });
      await handlers.handleDurum(ctx);
      assert.ok(ctx.replies[0].text.includes('Bugünkü manuel kullanım: 2 / 15'));

      // Limit 0 iken satır gösterilmemeli.
      const ctxZero = makeCtx('/durum');
      const handlersZero = createCommandHandlers({
        config: { dailyManualLimit: 0, timezone: 'Europe/Istanbul' },
        storage,
        clock: () => new Date('2026-12-20T08:00:00.000Z'),
      });
      await handlersZero.handleDurum(ctxZero);
      assert.ok(!ctxZero.replies[0].text.includes('Bugünkü manuel kullanım'));
    } finally {
      storage.close();
    }
  });

  it('/durum çalışma kaydı yokken de manuel kullanım satırını (0 / Y) gösterir', async () => {
    const storage = createBotStorage(':memory:', { timeZone: 'Europe/Istanbul' });
    try {
      const ctx = makeCtx('/durum');
      const handlers = createCommandHandlers({
        config: { dailyManualLimit: 15, timezone: 'Europe/Istanbul' },
        storage,
        clock: () => new Date('2026-12-20T08:00:00.000Z'),
      });

      await handlers.handleDurum(ctx);
      assert.ok(ctx.replies[0].text.includes('Henüz bir çalışma kaydı yok.'));
      assert.ok(ctx.replies[0].text.includes('Bugünkü manuel kullanım: 0 / 15'));
    } finally {
      storage.close();
    }
  });

  it('createBot sourcesService verildiğinde /kaynak_ekle, /kaynak_sil ve /kaynak_test komutlarını bağlar', async () => {
    const logSpy = createLogSpy();
    const apiCalls = [];
    const bot = createBot({
      config: {
        telegramBotToken: '123456:fake-token',
        telegramChatId: '-100555',
        timezone: 'Europe/Istanbul',
        isProduction: false,
      },
      logger: logSpy.logger,
      checkAdmin: async () => true,
      sourcesService: {
        async list() {
          return [];
        },
        async add({ category, url, name }) {
          return { source: { category, url, name }, itemCount: 2, total: 3 };
        },
        async remove(id) {
          return { removed: { name: id }, total: 2 };
        },
        async testAll() {
          return { items: [], errors: [], sourceStats: [{ name: 'Feed A', ok: true, count: 4 }] };
        },
      },
    });
    bot.botInfo = {
      id: 999,
      is_bot: true,
      first_name: 'TestBot',
      username: 'gdg_test_bot',
      can_join_groups: true,
      can_read_all_group_messages: false,
      supports_inline_queries: false,
      can_connect_to_business: false,
      has_main_web_app: false,
    };
    bot.api.config.use(async (_prev, method, payload) => {
      apiCalls.push({ method, payload });
      return { ok: true, result: { message_id: apiCalls.length, chat: { id: -100555 } } };
    });

    const baseMessage = (id, text) => ({
      update_id: id,
      message: {
        message_id: id,
        date: 1700000000,
        chat: { id: -100555, type: 'supergroup', title: 'Test' },
        from: { id: 123, is_bot: false, first_name: 'Ali' },
        text,
        entities: [{ offset: 0, length: text.split(' ')[0].length, type: 'bot_command' }],
      },
    });

    await bot.handleUpdate(baseMessage(1, '/kaynak_ekle dev https://example.com/rss.xml Test Feed'));
    await bot.handleUpdate(baseMessage(2, '/kaynak_sil Test Feed'));
    await bot.handleUpdate(baseMessage(3, '/kaynak_test'));

    assert.ok(apiCalls.some((c) => c.method === 'editMessageText' && c.payload.text.includes('Test Feed')));
    assert.ok(apiCalls.some((c) => c.method === 'sendMessage' && c.payload.text.includes('Kaynak silindi')));
    assert.ok(apiCalls.some((c) => c.method === 'editMessageText' && c.payload.text.includes('1/1 kaynak çalışıyor')));
  });

  it('BOT_COMMANDS Telegram setMyCommands biçim kurallarına uyar', () => {
    const names = BOT_COMMANDS.map((c) => c.command);
    assert.deepEqual(names, [
      'taslak',
      'durum',
      'kaynaklar',
      'kaynak_test',
      'kaynak_ekle',
      'kaynak_sil',
      'yardim',
      'id',
    ]);
    assert.equal(new Set(names).size, BOT_COMMANDS.length);
    for (const entry of BOT_COMMANDS) {
      assert.match(entry.command, /^[a-z0-9_]{1,32}$/);
      assert.equal(typeof entry.description, 'string');
      assert.ok(entry.description.length >= 1 && entry.description.length <= 256);
    }
  });

  it('/yardim kısa Türkçe HTML rehberini gösterir; createBot /yardim ve /help komutlarını bağlar', async () => {
    const ctx = makeCtx('/yardim');
    const handlers = createCommandHandlers({});
    await handlers.handleYardim(ctx);

    assert.equal(ctx.replies.length, 1);
    const { text, options } = ctx.replies[0];
    assert.equal(options.parse_mode, 'HTML');
    assert.equal(options.link_preview_options.is_disabled, true);
    for (const snippet of [
      '/taslak',
      '/durum',
      '/kaynaklar',
      '/kaynak_test',
      '/yardim',
      '/id',
      '/kaynak_ekle &lt;kategori&gt; &lt;url&gt; &lt;Kaynak Adı&gt;',
      '/kaynak_sil &lt;Kaynak Adı veya URL&gt;',
      'Yapay Zekâ',
      'Yazılım',
      'Oyun',
      'Kariyer',
      'hiçbir platforma kendi başına paylaşım yapmaz',
    ]) {
      assert.ok(text.includes(snippet), `Eksik metin: ${snippet}`);
    }

    const logSpy = createLogSpy();
    const apiCalls = [];
    const bot = createBot({
      config: {
        telegramBotToken: '123456:fake-token',
        telegramChatId: '-100555',
        timezone: 'Europe/Istanbul',
        isProduction: false,
      },
      logger: logSpy.logger,
    });
    bot.botInfo = {
      id: 999,
      is_bot: true,
      first_name: 'TestBot',
      username: 'gdg_test_bot',
      can_join_groups: true,
      can_read_all_group_messages: false,
      supports_inline_queries: false,
      can_connect_to_business: false,
      has_main_web_app: false,
    };
    bot.api.config.use(async (_prev, method, payload) => {
      apiCalls.push({ method, payload });
      return { ok: true, result: { message_id: apiCalls.length, chat: { id: -100555 } } };
    });

    const baseMessage = (id, cmd) => ({
      update_id: id,
      message: {
        message_id: id,
        date: 1700000000,
        chat: { id: -100555, type: 'supergroup', title: 'Test' },
        from: { id: 123, is_bot: false, first_name: 'Ali' },
        text: cmd,
        entities: [{ offset: 0, length: cmd.length, type: 'bot_command' }],
      },
    });

    await bot.handleUpdate(baseMessage(1, '/yardim'));
    await bot.handleUpdate(baseMessage(2, '/help'));

    assert.equal(apiCalls.length, 2);
    assert.ok(apiCalls[0].payload.text.includes('GDG Haber Botu Yardım'));
    assert.ok(apiCalls[1].payload.text.includes('GDG Haber Botu Yardım'));
    assert.equal(apiCalls[0].payload.parse_mode, 'HTML');
    assert.equal(apiCalls[1].payload.parse_mode, 'HTML');
  });
});
