import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createBotStorage } from '../src/services/botStorage.js';
import { CALLBACK_DATA_PATTERN, createCallbackHandler } from '../src/bot/callbacks.js';
import { createBot } from '../src/bot/createBot.js';
import { buildDraftKeyboard } from '../src/bot/keyboard.js';
import { createTelegramChannel } from '../src/channels/telegramChannel.js';
import { BusyError, classifyError } from '../src/services/errors.js';
import { renderTelegramHtml } from '../src/services/render.js';

function makeDraft(overrides = {}) {
  const id = overrides.id ?? 'a'.repeat(64);
  const title = overrides.title ?? 'Yeni Yapay Zeka Sürümü';
  const summary = overrides.summary ?? 'Kısa ve net özet cümlesi.';
  const question = overrides.question ?? 'Sizce bu yenilik ne kadar faydalı?';
  const url = overrides.url ?? 'https://example.com/haber';
  return {
    id,
    category: overrides.category ?? 'ai',
    title,
    summary,
    question,
    url,
    source: overrides.source ?? 'Example Tech',
    text:
      overrides.text ??
      `🤖 *${title}*\n${summary}\n🔗 Detaylı bilgi için: ${url}\n💬 ${question}`,
  };
}

function makeFakeApi() {
  let nextMessageId = 200;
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

function makeCtx({ data, match, from } = {}) {
  const answers = [];
  return {
    answers,
    match,
    from,
    callbackQuery: data !== undefined ? { data } : undefined,
    async answerCallbackQuery(options) {
      answers.push(options);
    },
  };
}

function createHarness({ clockDate = '2026-12-19T06:15:00.000Z', draftService } = {}) {
  const storage = createBotStorage(':memory:', { now: () => new Date(clockDate) });
  const api = makeFakeApi();
  const logger = makeLogger();
  const telegramChannel = createTelegramChannel({
    api,
    chatId: '-100555',
    storage,
    timezone: 'Europe/Istanbul',
    clock: () => new Date(clockDate),
    logger,
  });
  const service = draftService ?? {
    async run() {
      throw new Error('beklenmeyen run çağrısı');
    },
  };
  const handler = createCallbackHandler({
    storage,
    draftService: service,
    telegramChannel,
    logger,
  });

  return { storage, api, logger, telegramChannel, handler };
}

describe('createCallbackHandler', () => {
  it('geçersiz veya bulunamayan key için geçersiz taslak yanıtı döner', async () => {
    const { storage, api, handler } = createHarness();
    try {
      for (const ctx of [
        makeCtx({ data: 'bad:data' }),
        makeCtx({ data: 'rw:abc' }),
        makeCtx({ data: 'rw:0' }),
        makeCtx({ data: 'rw:9999999999999999999999' }),
        makeCtx({ data: 'rw:999', match: CALLBACK_DATA_PATTERN.exec('rw:999') }),
      ]) {
        await handler(ctx);
        assert.deepEqual(ctx.answers, [
          { text: 'Bu taslak artık geçerli değil.', show_alert: false },
        ]);
      }
      assert.equal(api.calls.length, 0);
    } finally {
      storage.close();
    }
  });

  it('shared, closed ve replaced durumundaki taslakları reddeder', async () => {
    let runCalls = 0;
    const { storage, api, handler } = createHarness({
      draftService: {
        async run() {
          runCalls += 1;
          throw new Error('çağrılmamalı');
        },
      },
    });

    try {
      for (const status of ['shared', 'closed', 'replaced']) {
        const key = storage.saveDraft({
          draft: makeDraft({ id: status.padEnd(64, 'x') }),
          trigger: 'cron',
          status,
          chatId: '-100555',
          messageId: 10,
        });
        const ctx = makeCtx({ data: `rw:${key}` });
        await handler(ctx);
        assert.deepEqual(ctx.answers, [
          { text: 'Bu taslak artık geçerli değil.', show_alert: false },
        ]);
      }
      assert.equal(runCalls, 0);
      assert.equal(api.calls.length, 0);
    } finally {
      storage.close();
    }
  });

  it('rw başarı akışında sameItemId, parentKey ve onSlow çalışır, aynı mesaj yeni key ile güncellenir', async () => {
    const events = [];
    const oldDraft = makeDraft({ id: '1'.repeat(64), title: 'Eski Başlık' });
    const newDraft = makeDraft({ id: '1'.repeat(64), title: 'Yeniden Yazılan Başlık' });
    let capturedOpts = null;
    let newKey = null;

    const { storage, api, handler } = createHarness({
      draftService: {
        async run(opts) {
          events.push('run');
          capturedOpts = opts;
          await opts.onSlow();
          newKey = storage.saveDraft({
            draft: newDraft,
            trigger: 'button',
            parentKey: opts.parentKey,
            day: '2026-12-19',
          });
          return { draft: newDraft, key: newKey, runId: 1 };
        },
      },
    });

    try {
      const oldKey = storage.saveDraft({
        draft: oldDraft,
        trigger: 'cron',
        day: '2026-12-19',
        chatId: '-100555',
        messageId: 77,
      });

      const ctx = {
        answers: [],
        match: CALLBACK_DATA_PATTERN.exec(`rw:${oldKey}`),
        callbackQuery: { data: `rw:${oldKey}` },
        async answerCallbackQuery(options) {
          events.push('answer');
          this.answers.push(options);
        },
      };

      await handler(ctx);

      assert.deepEqual(events, ['answer', 'run']);
      assert.deepEqual(ctx.answers, [{ text: '✍️ Yeniden yazılıyor…' }]);
      assert.equal(capturedOpts.trigger, 'button');
      assert.equal(capturedOpts.sameItemId, oldDraft.id);
      assert.equal(capturedOpts.excludeIds, undefined);
      assert.equal(capturedOpts.parentKey, oldKey);

      assert.equal(api.calls.length, 2);
      assert.equal(api.calls[0].method, 'editMessageText');
      assert.equal(api.calls[0].messageId, 77);
      assert.equal(api.calls[0].text, renderTelegramHtml(oldDraft, { slowNotice: true }));

      assert.equal(api.calls[1].method, 'editMessageText');
      assert.equal(api.calls[1].messageId, 77);
      assert.equal(api.calls[1].text, renderTelegramHtml(newDraft));
      assert.deepEqual(
        api.calls[1].options.reply_markup.inline_keyboard,
        buildDraftKeyboard(newKey, newDraft).inline_keyboard,
      );

      assert.equal(storage.getDraft(oldKey).status, 'replaced');
      const storedNew = storage.getDraft(newKey);
      assert.equal(storedNew.status, 'pending');
      assert.equal(storedNew.parent_key, oldKey);
      assert.equal(storedNew.chat_id, '-100555');
      assert.equal(storedNew.message_id, 77);
    } finally {
      storage.close();
    }
  });

  it('nx başarı akışında chain(key) tüm benzersiz draft_id zincirini excludeIds olarak verir', async () => {
    const d1 = makeDraft({ id: 'a'.repeat(64), title: 'Haber 1' });
    const d2 = makeDraft({ id: 'b'.repeat(64), title: 'Haber 2' });
    const d3 = makeDraft({ id: 'c'.repeat(64), title: 'Haber 3' });
    const d4 = makeDraft({ id: 'd'.repeat(64), title: 'Haber 4' });
    let capturedOpts = null;
    let newKey = null;

    const { storage, api, handler } = createHarness({
      draftService: {
        async run(opts) {
          capturedOpts = opts;
          newKey = storage.saveDraft({
            draft: d4,
            trigger: 'button',
            parentKey: opts.parentKey,
            day: '2026-12-19',
          });
          return { draft: d4, key: newKey, runId: 2 };
        },
      },
    });

    try {
      const k1 = storage.saveDraft({ draft: d1, trigger: 'cron', status: 'replaced', day: '2026-12-19' });
      const k2 = storage.saveDraft({
        draft: d2,
        trigger: 'button',
        parentKey: k1,
        status: 'replaced',
        day: '2026-12-19',
      });
      const k2Rewrite = storage.saveDraft({
        draft: d2,
        trigger: 'button',
        parentKey: k2,
        status: 'replaced',
        day: '2026-12-19',
      });
      const k3 = storage.saveDraft({
        draft: d3,
        trigger: 'button',
        parentKey: k2Rewrite,
        status: 'pending',
        day: '2026-12-19',
        chatId: '-100555',
        messageId: 88,
      });

      const ctx = makeCtx({ data: `nx:${k3}` });
      await handler(ctx);

      assert.deepEqual(ctx.answers, [{ text: '🔄 Başka haber aranıyor…' }]);
      assert.equal(capturedOpts.trigger, 'button');
      assert.equal(capturedOpts.sameItemId, undefined);
      assert.equal(capturedOpts.parentKey, k3);
      assert.deepEqual(new Set(capturedOpts.excludeIds), new Set([d1.id, d2.id, d3.id]));
      assert.equal(capturedOpts.excludeIds.length, 3);

      assert.equal(storage.getDraft(k3).status, 'replaced');
      assert.equal(storage.getDraft(newKey).message_id, 88);
      assert.equal(api.calls.length, 1);
      assert.equal(api.calls[0].messageId, 88);
    } finally {
      storage.close();
    }
  });

  it('late taslakta rw ve ok kabul edilir (ADR-011)', async () => {
    const lateDraft = makeDraft({ id: 'e'.repeat(64), title: 'Geç Gelen' });
    const rewrittenDraft = makeDraft({ id: 'e'.repeat(64), title: 'Geç Gelen Yeniden' });

    const { storage, api, handler } = createHarness({
      draftService: {
        async run(opts) {
          await opts.onSlow();
          const key = storage.saveDraft({
            draft: rewrittenDraft,
            trigger: 'button',
            parentKey: opts.parentKey,
            day: '2026-12-19',
          });
          return { draft: rewrittenDraft, key, runId: 3 };
        },
      },
    });

    try {
      const lateRwKey = storage.saveDraft({
        draft: lateDraft,
        trigger: 'cron',
        status: 'late',
        day: '2026-12-19',
        chatId: '-100555',
        messageId: 50,
      });
      const lateOkKey = storage.saveDraft({
        draft: makeDraft({ id: 'f'.repeat(64), title: 'Geç Gelen Paylaş' }),
        trigger: 'cron',
        status: 'late',
        day: '2026-12-20',
        chatId: '-100555',
        messageId: 51,
      });

      const rwCtx = makeCtx({ data: `rw:${lateRwKey}` });
      await handler(rwCtx);
      assert.equal(storage.getDraft(lateRwKey).status, 'replaced');
      assert.equal(
        api.calls[0].text,
        renderTelegramHtml(lateDraft, { lateNote: true, slowNotice: true }),
      );
      assert.equal(api.calls[1].text, renderTelegramHtml(rewrittenDraft));

      const okCtx = makeCtx({ data: `ok:${lateOkKey}`, from: { first_name: 'Deniz' } });
      await handler(okCtx);
      assert.equal(storage.getDraft(lateOkKey).status, 'shared');
      assert.equal(storage.getDraft(lateOkKey).shared_by, 'Deniz');
      assert.deepEqual(okCtx.answers, [{ text: '✅ Paylaşıldı olarak işaretlendi.' }]);
    } finally {
      storage.close();
    }
  });

  it('ok eylemi shared_by önceliklerini uygular, diğer pending/late taslakları kapatır ve markDraftAsSent çağırmaz', async () => {
    const { storage, api, logger, handler } = createHarness();
    const callbacksSource = fs.readFileSync(new URL('../src/bot/callbacks.js', import.meta.url), 'utf8');
    const codeOnly = callbacksSource.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.ok(!codeOnly.includes('markDraftAsSent'), 'ADR-017: callbacks.js markDraftAsSent kullanmamalı');

    try {
      const kTodayShared = storage.saveDraft({
        draft: makeDraft({ id: '1'.repeat(64), title: 'Bugün Paylaşılan' }),
        trigger: 'cron',
        day: '2026-12-19',
        chatId: '-100555',
        messageId: 101,
      });
      const kTodayPending = storage.saveDraft({
        draft: makeDraft({ id: '2'.repeat(64), title: 'Bugün Bekleyen' }),
        trigger: 'command',
        day: '2026-12-19',
        chatId: '-100555',
        messageId: 102,
      });
      const kTodayLate = storage.saveDraft({
        draft: makeDraft({ id: '3'.repeat(64), title: 'Bugün Geç Gelen' }),
        trigger: 'cron',
        status: 'late',
        day: '2026-12-19',
        chatId: '-100555',
        messageId: 103,
      });
      const kOtherDay = storage.saveDraft({
        draft: makeDraft({ id: '4'.repeat(64), title: 'Ertesi Gün' }),
        trigger: 'cron',
        day: '2026-12-20',
        chatId: '-100555',
        messageId: 104,
      });

      const okCtx = makeCtx({
        data: `ok:${kTodayShared}`,
        from: { first_name: 'Ayşe', last_name: 'Yılmaz', username: 'aysey' },
      });
      await handler(okCtx);

      assert.equal(storage.getDraft(kTodayShared).status, 'shared');
      assert.equal(storage.getDraft(kTodayShared).shared_by, 'Ayşe Yılmaz');
      assert.equal(storage.getDraft(kTodayPending).status, 'closed');
      assert.equal(storage.getDraft(kTodayLate).status, 'closed');
      assert.equal(storage.getDraft(kOtherDay).status, 'pending');

      assert.deepEqual(okCtx.answers, [{ text: '✅ Paylaşıldı olarak işaretlendi.' }]);
      assert.equal(api.calls.length, 3);
      assert.equal(api.calls[0].messageId, 101);
      assert.deepEqual(api.calls[0].options.reply_markup, { inline_keyboard: [] });
      assert.ok(api.calls[0].text.includes('Ayşe Yılmaz'));
      assert.equal(api.calls[1].messageId, 102);
      assert.deepEqual(api.calls[1].options.reply_markup, { inline_keyboard: [] });
      assert.ok(api.calls[1].text.includes('Bugünün haberi paylaşıldı.'));
      assert.equal(api.calls[2].messageId, 103);
      assert.deepEqual(api.calls[2].options.reply_markup, { inline_keyboard: [] });
      assert.ok(api.calls[2].text.includes('Bugünün haberi paylaşıldı.'));

      // İkinci ok tıklaması işe yaramaz.
      const secondOkCtx = makeCtx({ data: `ok:${kTodayShared}`, from: { first_name: 'Mehmet' } });
      await handler(secondOkCtx);
      assert.deepEqual(secondOkCtx.answers, [
        { text: 'Bu taslak artık geçerli değil.', show_alert: false },
      ]);
      assert.equal(storage.getDraft(kTodayShared).shared_by, 'Ayşe Yılmaz');
      assert.equal(api.calls.length, 3);

      // first_name tek başına, username ve fallback durumları; close hatası yutulur.
      const kUser = storage.saveDraft({
        draft: makeDraft({ id: '5'.repeat(64) }),
        trigger: 'command',
        day: '2026-12-21',
        chatId: '-100555',
        messageId: 105,
      });
      const kUserOther = storage.saveDraft({
        draft: makeDraft({ id: '6'.repeat(64) }),
        trigger: 'command',
        day: '2026-12-21',
        chatId: '-100555',
        messageId: 106,
      });
      const kFallback = storage.saveDraft({
        draft: makeDraft({ id: '7'.repeat(64) }),
        trigger: 'command',
        day: '2026-12-22',
        chatId: '-100555',
        messageId: 107,
      });

      const closeErrApi = api.setEditError;
      await handler(makeCtx({ data: `ok:${kUser}`, from: { username: 'ali_dev' } }));
      assert.equal(storage.getDraft(kUser).shared_by, 'ali_dev');
      assert.equal(storage.getDraft(kUserOther).status, 'closed');

      closeErrApi(new Error('Bad Request: message to edit not found'));
      await handler(makeCtx({ data: `ok:${kFallback}`, from: {} }));
      assert.equal(storage.getDraft(kFallback).shared_by, 'Bilinmeyen kullanıcı');
      assert.ok(logger.entries.some((e) => e.level === 'error' || e.level === 'warn'));
    } finally {
      storage.close();
    }
  });

  it('kapatma sırasında Telegram hatası yutulur ve kalan diğer taslaklar yine kapatılır (ADR-014)', async () => {
    const { storage, api, logger, handler } = createHarness();
    const origEdit = api.editMessageText;
    api.editMessageText = async (chatId, messageId, text, options) => {
      if (messageId === 302) {
        throw new Error('Bad Request: message to edit not found');
      }
      return origEdit(chatId, messageId, text, options);
    };

    try {
      const k1 = storage.saveDraft({
        draft: makeDraft({ id: '1'.repeat(64) }),
        trigger: 'cron',
        day: '2026-12-19',
        chatId: '-100555',
        messageId: 301,
      });
      const k2 = storage.saveDraft({
        draft: makeDraft({ id: '2'.repeat(64) }),
        trigger: 'command',
        day: '2026-12-19',
        chatId: '-100555',
        messageId: 302,
      });
      const k3 = storage.saveDraft({
        draft: makeDraft({ id: '3'.repeat(64) }),
        trigger: 'command',
        day: '2026-12-19',
        chatId: '-100555',
        messageId: 303,
      });

      const ctx = makeCtx({ data: `ok:${k1}`, from: { first_name: 'Ece' } });
      await handler(ctx);

      assert.equal(storage.getDraft(k1).status, 'shared');
      assert.equal(storage.getDraft(k2).status, 'closed');
      assert.equal(storage.getDraft(k3).status, 'closed');
      assert.ok(logger.entries.some((e) => e.event === 'telegram_close_failed' && e.key === k2));
      assert.equal(api.calls.length, 2); // 301 ve 303 başarılı (302 throw etti)
    } finally {
      storage.close();
    }
  });

  it('rw CACHE_MISS hatasında onSlow notu temizlenir, eski klavye korunur ve userMessage gider', async () => {
    const draft = makeDraft({ id: '8'.repeat(64), title: 'Önbellekte Yok' });
    const cacheErr = new Error('Haber onbellekte bulunamadi: raw-internal-id');
    cacheErr.classified = classifyError(cacheErr);

    const { storage, api, handler } = createHarness({
      draftService: {
        async run(opts) {
          await opts.onSlow();
          throw cacheErr;
        },
      },
    });

    try {
      const key = storage.saveDraft({
        draft,
        trigger: 'cron',
        day: '2026-12-19',
        chatId: '-100555',
        messageId: 400,
      });

      const ctx = makeCtx({ data: `rw:${key}` });
      await handler(ctx);

      assert.equal(storage.getDraft(key).status, 'pending');
      assert.equal(api.calls.length, 3);
      assert.equal(api.calls[0].method, 'editMessageText');
      assert.equal(api.calls[0].text, renderTelegramHtml(draft, { slowNotice: true }));

      assert.equal(api.calls[1].method, 'editMessageText');
      assert.equal(api.calls[1].messageId, 400);
      assert.equal(api.calls[1].text, renderTelegramHtml(draft));
      assert.deepEqual(
        api.calls[1].options.reply_markup.inline_keyboard,
        buildDraftKeyboard(key, draft).inline_keyboard,
      );

      assert.equal(api.calls[2].method, 'sendMessage');
      assert.equal(api.calls[2].text, 'Bu haber artık önbellekte yok, "Başka haber"i deneyin.');
      assert.ok(!api.calls[2].text.includes('raw-internal-id'));
    } finally {
      storage.close();
    }
  });

  it('rw BUSY hatasında eski mesaj bozulmaz ve userMessage gönderilir', async () => {
    const draft = makeDraft({ id: '9'.repeat(64), title: 'Meşgul Testi' });
    const busyErr = new BusyError();
    busyErr.classified = classifyError(busyErr);

    const { storage, api, handler } = createHarness({
      draftService: {
        async run() {
          throw busyErr;
        },
      },
    });

    try {
      const key = storage.saveDraft({
        draft,
        trigger: 'cron',
        day: '2026-12-19',
        chatId: '-100555',
        messageId: 401,
      });

      const ctx = makeCtx({ data: `rw:${key}` });
      await handler(ctx);

      assert.equal(storage.getDraft(key).status, 'pending');
      assert.equal(api.calls.length, 1);
      assert.equal(api.calls[0].method, 'sendMessage');
      assert.equal(api.calls[0].text, busyErr.classified.userMessage);
    } finally {
      storage.close();
    }
  });

  it('createBot callback bağımlılıkları verildiğinde callback handler bağlar', () => {
    const { storage, logger, telegramChannel } = createHarness();
    try {
      const bot = createBot({
        config: { telegramBotToken: '123456:fake-token', telegramChatId: '-100555', isProduction: false },
        logger,
        storage,
        telegramChannel,
        draftService: { async run() { throw new Error('unused'); } },
      });
      assert.ok(bot);
    } finally {
      storage.close();
    }
  });

  it('rw sürerken taslak paylaşıldıysa yeni taslak closed yapılır ve paylaşılmış mesaj ezilmez (ADR-014)', async () => {
    const oldDraft = makeDraft({ id: 'a'.repeat(64), title: 'Eski' });
    const newDraft = makeDraft({ id: 'a'.repeat(64), title: 'Yeni' });
    let newKey = null;

    const { storage, api, logger, handler } = createHarness({
      draftService: {
        async run(opts) {
          storage.setStatus(opts.parentKey, 'shared', 'Zeynep');
          newKey = storage.saveDraft({
            draft: newDraft,
            trigger: 'button',
            parentKey: opts.parentKey,
            day: '2026-12-19',
          });
          return { draft: newDraft, key: newKey, runId: 5 };
        },
      },
    });

    try {
      const oldKey = storage.saveDraft({
        draft: oldDraft,
        trigger: 'cron',
        day: '2026-12-19',
        chatId: '-100555',
        messageId: 500,
      });

      await handler(makeCtx({ data: `rw:${oldKey}` }));

      assert.equal(storage.getDraft(oldKey).status, 'shared');
      assert.equal(storage.getDraft(newKey).status, 'closed');
      assert.equal(api.calls.length, 1);
      assert.equal(api.calls[0].method, 'sendMessage');
      assert.equal(api.calls[0].text, 'ℹ️ Bugünün haberi paylaşıldı.');
      assert.equal(storage.getDraft(newKey).message_id, null);
      assert.ok(logger.entries.some((e) => e.event === 'callback_draft_closed_concurrent_share'));
    } finally {
      storage.close();
    }
  });

  it('rw sırasında replaceWithDraft hata verirse eski taslak replaced olmaz ve yeni taslak ayrı gönderilir', async () => {
    const oldDraft = makeDraft({ id: 'b'.repeat(64), title: 'Eski Taslak' });
    const newDraft = makeDraft({ id: 'b'.repeat(64), title: 'Yeni Taslak' });
    let newKey = null;

    const { storage, api, logger, handler } = createHarness({
      draftService: {
        async run(opts) {
          newKey = storage.saveDraft({
            draft: newDraft,
            trigger: 'button',
            parentKey: opts.parentKey,
            day: '2026-12-19',
          });
          return { draft: newDraft, key: newKey, runId: 6 };
        },
      },
    });

    try {
      const oldKey = storage.saveDraft({
        draft: oldDraft,
        trigger: 'cron',
        day: '2026-12-19',
        chatId: '-100555',
        messageId: 600,
      });

      api.setEditError(new Error('Bad Request: message to edit not found'));
      await handler(makeCtx({ data: `rw:${oldKey}` }));

      assert.equal(storage.getDraft(oldKey).status, 'pending');
      assert.equal(api.calls.length, 2);
      assert.equal(api.calls[0].method, 'editMessageText');
      assert.equal(api.calls[1].method, 'sendMessage');
      assert.equal(api.calls[1].text, renderTelegramHtml(newDraft));
      assert.equal(storage.getDraft(newKey).message_id, api.calls[1].messageId);
      assert.ok(logger.entries.some((e) => e.event === 'callback_replace_failed'));
    } finally {
      storage.close();
    }
  });
});
