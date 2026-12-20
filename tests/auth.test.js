import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createAuthMiddleware, isGroupAdmin } from '../src/bot/auth.js';

describe('createAuthMiddleware', () => {
  it('yetkili sohbetten gelen mesaj ve callback güncellemelerinde next() çağrılır', async () => {
    const middleware = createAuthMiddleware({ telegramChatId: '-100123456', isProduction: true });

    let called = 0;
    await middleware({ chat: { id: -100123456 }, message: { text: '/taslak' } }, async () => {
      called += 1;
    });
    await middleware(
      { chat: { id: -100123456 }, callbackQuery: { data: 'rw:1' } },
      async () => {
        called += 1;
      },
    );

    assert.equal(called, 2);
  });

  it('yetkisiz sohbetten gelen /taslak komutu sessizce yok sayılır', async () => {
    const middleware = createAuthMiddleware({ telegramChatId: '-100123456', isProduction: false });
    let called = false;

    await middleware({ chat: { id: -100999999 }, message: { text: '/taslak' } }, async () => {
      called = true;
    });

    assert.equal(called, false);
  });

  it('yetkisiz sohbetten gelen callback_query (mesaj /id olsa bile) yok sayılır', async () => {
    const middleware = createAuthMiddleware({ telegramChatId: '-100123456', isProduction: false });
    let called = false;

    await middleware(
      {
        chat: { id: -100999999 },
        callbackQuery: { data: 'ok:1', message: { text: '/id' } },
      },
      async () => {
        called = true;
      },
    );

    assert.equal(called, false);
  });

  it('chatId boşken (idOnlyMode) /id kabul edilir, diğer komutlar yok sayılır', async () => {
    const middleware = createAuthMiddleware({ telegramChatId: '', isProduction: true });
    let idCalled = false;
    let otherCalled = false;

    await middleware({ chat: { id: 42 }, message: { text: '/id' } }, async () => {
      idCalled = true;
    });
    await middleware({ chat: { id: 42 }, message: { text: '/taslak' } }, async () => {
      otherCalled = true;
    });

    assert.equal(idCalled, true);
    assert.equal(otherCalled, false);
  });

  it('dev ortamında chatId doluyken yetkisiz sohbetten /id kabul edilir', async () => {
    const middleware = createAuthMiddleware({ telegramChatId: '-100123456', isProduction: false });
    let called = false;

    await middleware({ chat: { id: -100999999 }, message: { text: '/id' } }, async () => {
      called = true;
    });

    assert.equal(called, true);
  });

  it('production ortamında chatId doluyken yetkisiz sohbetten /id reddedilir', async () => {
    const middleware = createAuthMiddleware({ telegramChatId: '-100123456', isProduction: true });
    let unauthCalled = false;
    let authCalled = false;

    await middleware({ chat: { id: -100999999 }, message: { text: '/id' } }, async () => {
      unauthCalled = true;
    });
    await middleware({ chat: { id: -100123456 }, message: { text: '/id' } }, async () => {
      authCalled = true;
    });

    assert.equal(unauthCalled, false);
    assert.equal(authCalled, true);
  });

  it('/id@botname varyantlarını kabul eder, benzer önekleri (/idinfo) reddeder', async () => {
    const middleware = createAuthMiddleware({ telegramChatId: '', isProduction: false });
    const results = [];

    for (const text of ['/id@gdg_test_bot', '/id@gdg_test_bot extra', '/idinfo', '/id2']) {
      let called = false;
      await middleware({ chat: { id: 10 }, message: { text } }, async () => {
        called = true;
      });
      results.push({ text, called });
    }

    assert.deepEqual(results, [
      { text: '/id@gdg_test_bot', called: true },
      { text: '/id@gdg_test_bot extra', called: true },
      { text: '/idinfo', called: false },
      { text: '/id2', called: false },
    ]);
  });
});

describe('isGroupAdmin', () => {
  it('TELEGRAM_ADMIN_IDS içindeki kullanıcı API çağrılmadan yönetici sayılır', async () => {
    let apiCalled = false;
    const result = await isGroupAdmin(
      {
        from: { id: 12345 },
        chat: { id: -100123456 },
        getChatMember: async () => {
          apiCalled = true;
          return { status: 'member' };
        },
      },
      { telegramAdminIds: ['12345', '67890'] },
    );

    assert.equal(result, true);
    assert.equal(apiCalled, false);
  });

  it('administrator ve creator durumları true döner', async () => {
    const asAdmin = await isGroupAdmin({
      from: { id: 10 },
      chat: { id: -1001 },
      getChatMember: async () => ({ status: 'administrator' }),
    });
    const asCreator = await isGroupAdmin({
      from: { id: 11 },
      chat: { id: -1001 },
      api: { getChatMember: async () => ({ status: 'creator' }) },
    });

    assert.equal(asAdmin, true);
    assert.equal(asCreator, true);
  });

  it('normal member ve left/kicked kullanıcılar false döner', async () => {
    const asMember = await isGroupAdmin({
      from: { id: 20 },
      chat: { id: -1001 },
      getChatMember: async () => ({ status: 'member' }),
    });
    const asLeft = await isGroupAdmin({
      from: { id: 21 },
      chat: { id: -1001 },
      getChatMember: async () => ({ status: 'left' }),
    });

    assert.equal(asMember, false);
    assert.equal(asLeft, false);
  });

  it('anonim grup yöneticisi (GroupAnonymousBot, aynı chat ID) true döner; farklı chat ID false döner', async () => {
    const validAnon = await isGroupAdmin({
      from: { id: 1087968824, username: 'GroupAnonymousBot' },
      senderChat: { id: -100555 },
      chat: { id: -100555 },
    });
    const mismatchedAnon = await isGroupAdmin({
      from: { id: 1087968824, username: 'GroupAnonymousBot' },
      senderChat: { id: -100999 },
      chat: { id: -100555 },
    });

    assert.equal(validAnon, true);
    assert.equal(mismatchedAnon, false);
  });

  it('API hatası veya eksik bilgi durumunda uyarı loglayıp fail-closed (false) döner', async () => {
    const warnings = [];
    const logger = {
      warn(event, fields) {
        warnings.push({ event, fields });
      },
    };
    const onError = await isGroupAdmin(
      {
        from: { id: 30 },
        chat: { id: -1001, type: 'supergroup' },
        getChatAdministrators: async () => {
          throw new Error('Admin list timeout');
        },
        getChatMember: async () => {
          throw new Error('Telegram timeout');
        },
      },
      undefined,
      logger,
    );
    const noChat = await isGroupAdmin({ from: { id: 30 } });
    const noUser = await isGroupAdmin({ chat: { id: -1001 } });
    const noApi = await isGroupAdmin({ from: { id: 30 }, chat: { id: -1001 } });

    assert.equal(onError, false);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].event, 'admin_check_failed');
    assert.equal(warnings[0].fields.chatType, 'supergroup');
    assert.equal(noChat, false);
    assert.equal(noUser, false);
    assert.equal(noApi, false);
  });

  it('özel sohbette (private) chat.id === from.id ise true döner', async () => {
    const allowed = await isGroupAdmin({
      from: { id: 42 },
      chat: { id: 42, type: 'private' },
      getChatMember: async () => ({ status: 'member' }),
    });
    const mismatched = await isGroupAdmin({
      from: { id: 42 },
      chat: { id: 99, type: 'private' },
    });

    assert.equal(allowed, true);
    assert.equal(mismatched, false);
  });

  it('getChatAdministrators ile yöneticiyi tanır ve listede olmayanı reddeder', async () => {
    const admins = [
      { user: { id: 100 }, status: 'creator' },
      { user: { id: 101 }, status: 'administrator' },
    ];
    let memberCalled = false;
    const isAdmin = await isGroupAdmin({
      from: { id: 101 },
      chat: { id: -1001, type: 'supergroup' },
      getChatAdministrators: async () => admins,
      getChatMember: async () => {
        memberCalled = true;
        return { status: 'member' };
      },
    });
    const isMember = await isGroupAdmin({
      from: { id: 202 },
      chat: { id: -1001, type: 'supergroup' },
      api: { getChatAdministrators: async () => admins },
    });

    assert.equal(isAdmin, true);
    assert.equal(memberCalled, false);
    assert.equal(isMember, false);
  });

  it('getChatAdministrators hata verirse getChatMember fallback kullanır', async () => {
    const fallbackAdmin = await isGroupAdmin({
      from: { id: 101 },
      chat: { id: -1001, type: 'supergroup' },
      getChatAdministrators: async () => {
        throw new Error('getChatAdministrators failed');
      },
      getChatMember: async () => ({ status: 'administrator' }),
    });

    assert.equal(fallbackAdmin, true);
  });
});
