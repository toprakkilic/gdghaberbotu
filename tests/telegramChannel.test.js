import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createBotStorage } from '../src/services/botStorage.js';
import { createCommandHandlers } from '../src/bot/commands.js';
import { buildDraftKeyboard } from '../src/bot/keyboard.js';
import { createTelegramChannel, isMessageNotModifiedError } from '../src/channels/telegramChannel.js';
import { buildWhatsAppLink, renderTelegramHtml } from '../src/services/render.js';
import { classifyError } from '../src/services/errors.js';

function makeDraft(overrides = {}) {
  return {
    id: overrides.id ?? 'a'.repeat(64),
    category: overrides.category ?? 'ai',
    title: overrides.title ?? 'Yeni Yapay Zeka Sürümü',
    summary: overrides.summary ?? 'Kısa ve net özet cümlesi.',
    question: overrides.question ?? 'Sizce bu yenilik ne kadar faydalı?',
    url: overrides.url ?? 'https://example.com/haber',
    source: overrides.source ?? 'Example Tech',
    text:
      overrides.text ??
      '🤖 *Yeni Yapay Zeka Sürümü*\nKısa ve net özet cümlesi.\n🔗 Detaylı bilgi için: https://example.com/haber\n💬 Sizce bu yenilik ne kadar faydalı?',
  };
}

function makeFakeApi() {
  let nextMessageId = 100;
  const calls = [];
  let editError = null;

  return {
    calls,
    setEditError(err) {
      editError = err;
    },
    async sendMessage(chatId, text, options) {
      const messageId = nextMessageId++;
      calls.push({ method: 'sendMessage', chatId, text, options, messageId });
      return { message_id: messageId, chat: { id: chatId }, text };
    },
    async editMessageText(chatId, messageId, text, options) {
      calls.push({ method: 'editMessageText', chatId, messageId, text, options });
      if (editError) {
        const err = editError;
        editError = null;
        throw err;
      }
      return { message_id: messageId, chat: { id: chatId }, text };
    },
  };
}

function makeLogger() {
  const entries = [];
  return {
    entries,
    info(event, fields) {
      entries.push({ level: 'info', event, ...fields });
    },
    warn(event, fields) {
      entries.push({ level: 'warn', event, ...fields });
    },
    error(event, fields) {
      entries.push({ level: 'error', event, ...fields });
    },
  };
}

describe('buildDraftKeyboard', () => {
  it('3 satırlı inline klavyeyi api.whatsapp.com/send bağlantısı ve kısa callback_data ile üretir', () => {
    const draft = makeDraft();
    const keyboard = buildDraftKeyboard(42, draft);
    const rows = keyboard.inline_keyboard;

    assert.equal(rows.length, 3);
    assert.ok(rows[0][0].url.startsWith('https://api.whatsapp.com/send?text='));
    assert.deepEqual(rows[0], [
      { text: "📲 WhatsApp'ta paylaş", url: buildWhatsAppLink(draft.text) },
    ]);
    assert.deepEqual(rows[1], [
      { text: '✍️ Yeniden yaz', callback_data: 'rw:42' },
      { text: '🔄 Başka haber', callback_data: 'nx:42' },
    ]);
    assert.deepEqual(rows[2], [{ text: '✅ Paylaşıldı', callback_data: 'ok:42' }]);
  });
});

describe('telegramChannel', () => {
  it('send HTML, kapalı link önizlemesi ve klavye ile gönderip storage.attachMessage çağırır', async () => {
    const storage = createBotStorage(':memory:', {
      now: () => new Date('2026-12-19T06:00:00.000Z'),
    });
    const api = makeFakeApi();
    const logger = makeLogger();
    const channel = createTelegramChannel({
      api,
      chatId: '-100555',
      storage,
      logger,
    });

    try {
      const draft = makeDraft();
      const key = storage.saveDraft({ draft, trigger: 'cron' });
      const sent = await channel.send(draft, { key });

      assert.equal(api.calls.length, 1);
      const call = api.calls[0];
      assert.equal(call.method, 'sendMessage');
      assert.equal(call.chatId, '-100555');
      assert.equal(call.text, renderTelegramHtml(draft));
      assert.equal(call.options.parse_mode, 'HTML');
      assert.deepEqual(call.options.link_preview_options, { is_disabled: true });
      assert.deepEqual(call.options.reply_markup.inline_keyboard, buildDraftKeyboard(key, draft).inline_keyboard);

      const stored = storage.getDraft(key);
      assert.equal(stored.chat_id, '-100555');
      assert.equal(stored.message_id, sent.message_id);
    } finally {
      storage.close();
    }
  });

  it('send late:true olduğunda Geç gelen taslak notunu ekler ve sendRaw link önizlemesini kapatır', async () => {
    const api = makeFakeApi();
    const channel = createTelegramChannel({ api, chatId: '-100555', logger: makeLogger() });
    const draft = makeDraft();

    await channel.send(draft, { late: true });
    await channel.sendRaw('⏳ Taslak hazırlanıyor…');

    assert.equal(api.calls[0].text, renderTelegramHtml(draft, { lateNote: true }));
    assert.equal(api.calls[0].options.reply_markup, undefined);
    assert.deepEqual(api.calls[1].options.link_preview_options, { is_disabled: true });
  });

  it('update mesajı günceller ve message is not modified hatasını yutar', async () => {
    const storage = createBotStorage(':memory:');
    const api = makeFakeApi();
    const logger = makeLogger();
    const channel = createTelegramChannel({ api, chatId: '-100555', storage, logger });

    try {
      const draft = makeDraft();
      const key = storage.saveDraft({ draft, trigger: 'command', chatId: '-100555', messageId: 77 });
      const updatedDraft = makeDraft({ title: 'Güncellenmiş Başlık' });

      await channel.update(key, updatedDraft, { slowNotice: true });
      assert.equal(api.calls[0].method, 'editMessageText');
      assert.equal(api.calls[0].messageId, 77);
      assert.equal(api.calls[0].text, renderTelegramHtml(updatedDraft, { slowNotice: true }));
      assert.equal(api.calls[0].options.parse_mode, 'HTML');
      assert.deepEqual(api.calls[0].options.link_preview_options, { is_disabled: true });
      assert.equal(api.calls[0].options.reply_markup.inline_keyboard.length, 3);

      const notModErr = Object.assign(new Error('Call to editMessageText failed!'), {
        description: 'Bad Request: message is not modified',
      });
      assert.equal(isMessageNotModifiedError(notModErr), true);
      api.setEditError(notModErr);

      const res = await channel.update(key, updatedDraft);
      assert.equal(res, null);
      assert.ok(logger.entries.some((e) => e.event === 'telegram_message_not_modified'));
    } finally {
      storage.close();
    }
  });

  it('markShared klavyeyi kaldırır ve paylaşıldı notu ile yerel saati ekler', async () => {
    const storage = createBotStorage(':memory:');
    const api = makeFakeApi();
    const channel = createTelegramChannel({
      api,
      chatId: '-100555',
      storage,
      timezone: 'Europe/Istanbul',
      clock: () => new Date('2026-12-19T06:15:00.000Z'), // 09:15 Istanbul
      logger: makeLogger(),
    });

    try {
      const draft = makeDraft();
      const key = storage.saveDraft({ draft, trigger: 'cron', chatId: '-100555', messageId: 88 });

      await channel.markShared(key, 'Ayşe');

      const call = api.calls[0];
      assert.equal(call.method, 'editMessageText');
      assert.equal(call.text, renderTelegramHtml(draft, { sharedBy: 'Ayşe', sharedAt: '09:15' }));
      assert.equal(call.options.parse_mode, 'HTML');
      assert.deepEqual(call.options.link_preview_options, { is_disabled: true });
      assert.deepEqual(call.options.reply_markup, { inline_keyboard: [] });
    } finally {
      storage.close();
    }
  });

  it('close klavyeyi kaldırır, kapandı notu ekler ve silinmiş mesaj hatasını yutarak loglar', async () => {
    const storage = createBotStorage(':memory:');
    const api = makeFakeApi();
    const logger = makeLogger();
    const channel = createTelegramChannel({ api, chatId: '-100555', storage, logger });

    try {
      const draft = makeDraft();
      const key = storage.saveDraft({ draft, trigger: 'command', chatId: '-100555', messageId: 91 });

      await channel.close(key);
      assert.equal(api.calls[0].text, renderTelegramHtml(draft, { closedNote: true }));
      assert.deepEqual(api.calls[0].options.reply_markup, { inline_keyboard: [] });

      api.setEditError(new Error('Bad Request: message to edit not found'));
      const res = await channel.close(key);
      assert.equal(res, null);
      assert.ok(logger.entries.some((e) => e.level === 'warn' && e.event === 'telegram_close_failed'));
    } finally {
      storage.close();
    }
  });

  it('replaceWithDraft editMessage hata verirse yeni taslağı eski mesaja bağlamaz', async () => {
    const storage = createBotStorage(':memory:');
    const api = makeFakeApi();
    const logger = makeLogger();
    const channel = createTelegramChannel({ api, chatId: '-100555', storage, logger });

    try {
      const draft = makeDraft();
      const key = storage.saveDraft({ draft, trigger: 'button' });
      api.setEditError(new Error('Bad Request: message to edit not found'));

      await assert.rejects(
        () => channel.replaceWithDraft(key, draft, '-100555', 123),
        /message to edit not found/,
      );
      assert.equal(storage.getDraft(key).chat_id, null);
      assert.equal(storage.getDraft(key).message_id, null);
    } finally {
      storage.close();
    }
  });
});

describe('commandHandlers', () => {
  it('handleId sohbet ID ve varsa kullanıcı ID değerini HTML <code> içinde döndürür', async () => {
    const logger = makeLogger();
    const handlers = createCommandHandlers({ config: { telegramChatId: '-100555' }, logger });
    const replies = [];

    await handlers.handleId({
      chat: { id: -100555 },
      async reply(text, options) {
        replies.push({ text, options });
      },
    });
    await handlers.handleId({
      chat: { id: -100555 },
      from: { id: 777 },
      async reply(text, options) {
        replies.push({ text, options });
      },
    });

    assert.equal(replies.length, 2);
    assert.equal(replies[0].text, "Bu sohbetin ID'si: <code>-100555</code>");
    assert.equal(replies[0].options.parse_mode, 'HTML');
    assert.deepEqual(replies[0].options.link_preview_options, { is_disabled: true });
    assert.equal(
      replies[1].text,
      "Bu sohbetin ID'si: <code>-100555</code>\nKullanıcı ID'si: <code>777</code>",
    );
  });

  it('handleTaslak yer tutucu -> onSlow -> aynı mesajı taslak + klavyeye dönüştürür', async () => {
    const storage = createBotStorage(':memory:');
    const api = makeFakeApi();
    const logger = makeLogger();
    const telegramChannel = createTelegramChannel({ api, chatId: '-100555', storage, logger });
    const draft = makeDraft();
    const key = storage.saveDraft({ draft, trigger: 'command' });

    const fakeDraftService = {
      async run({ trigger, onSlow }) {
        assert.equal(trigger, 'command');
        await onSlow();
        return { draft, key, runId: 1 };
      },
    };

    const handlers = createCommandHandlers({
      config: { telegramChatId: '-100555' },
      draftService: fakeDraftService,
      telegramChannel,
      logger,
    });

    try {
      await handlers.handleTaslak({ chat: { id: -100555 } });

      assert.equal(api.calls.length, 3);
      const [placeholderCall, slowCall, finalCall] = api.calls;

      assert.equal(placeholderCall.method, 'sendMessage');
      assert.equal(placeholderCall.text, '⏳ Taslak hazırlanıyor…');
      assert.deepEqual(placeholderCall.options.link_preview_options, { is_disabled: true });

      assert.equal(slowCall.method, 'editMessageText');
      assert.equal(slowCall.messageId, placeholderCall.messageId);
      assert.equal(slowCall.text, '⏳ Hâlâ hazırlanıyor…');

      assert.equal(finalCall.method, 'editMessageText');
      assert.equal(finalCall.messageId, placeholderCall.messageId);
      assert.equal(finalCall.text, renderTelegramHtml(draft));
      assert.equal(finalCall.options.parse_mode, 'HTML');
      assert.deepEqual(finalCall.options.link_preview_options, { is_disabled: true });
      assert.equal(finalCall.options.reply_markup.inline_keyboard.length, 3);

      const stored = storage.getDraft(key);
      assert.equal(stored.chat_id, '-100555');
      assert.equal(stored.message_id, placeholderCall.messageId);
    } finally {
      storage.close();
    }
  });

  it('handleTaslak hatada yer tutucu mesajı classified.userMessage ile klavyesiz günceller', async () => {
    const api = makeFakeApi();
    const logger = makeLogger();
    const telegramChannel = createTelegramChannel({ api, chatId: '-100555', logger });
    const rawErr = new Error('GEMINI_API_KEY missing secret-detail');
    const classified = classifyError(rawErr);
    rawErr.classified = classified;

    const fakeDraftService = {
      async run() {
        throw rawErr;
      },
    };

    const handlers = createCommandHandlers({
      config: { telegramChatId: '-100555' },
      draftService: fakeDraftService,
      telegramChannel,
      logger,
    });

    await handlers.handleTaslak({ chat: { id: -100555 } });

    assert.equal(api.calls.length, 2);
    assert.equal(api.calls[0].text, '⏳ Taslak hazırlanıyor…');
    assert.equal(api.calls[1].method, 'editMessageText');
    assert.equal(api.calls[1].messageId, api.calls[0].messageId);
    assert.equal(api.calls[1].text, classified.userMessage);
    assert.ok(!api.calls[1].text.includes('secret-detail'));
    assert.deepEqual(api.calls[1].options.reply_markup, { inline_keyboard: [] });
  });

  it('handleTaslak replaceWithDraft hata verirse yeni mesaj olarak taslağı gönderir (fallback)', async () => {
    const storage = createBotStorage(':memory:');
    const api = makeFakeApi();
    const logger = makeLogger();
    const telegramChannel = createTelegramChannel({ api, chatId: '-100555', storage, logger });
    const draft = makeDraft();
    const key = storage.saveDraft({ draft, trigger: 'command' });

    const handlers = createCommandHandlers({
      config: { telegramChatId: '-100555' },
      draftService: {
        async run() {
          return { draft, key, runId: 2 };
        },
      },
      telegramChannel,
      logger,
    });

    try {
      api.setEditError(new Error('Bad Request: message to edit not found'));
      await handlers.handleTaslak({ chat: { id: -100555 } });

      assert.equal(api.calls.length, 3);
      assert.equal(api.calls[0].method, 'sendMessage');
      assert.equal(api.calls[1].method, 'editMessageText');
      assert.equal(api.calls[2].method, 'sendMessage');
      assert.equal(api.calls[2].text, renderTelegramHtml(draft));
      assert.equal(storage.getDraft(key).message_id, api.calls[2].messageId);
      assert.ok(logger.entries.some((e) => e.event === 'taslak_replace_failed'));
    } finally {
      storage.close();
    }
  });
});
