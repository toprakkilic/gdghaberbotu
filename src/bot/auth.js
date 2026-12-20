import { log } from '../services/logger.js';

const ID_COMMAND_RE = /^\/id(?:@\w+)?(?:\s|$)/;

/**
 * Yalnızca yetkili Telegram sohbetinden gelen güncellemelerin işlenmesini sağlayan middleware.
 * İstisna: `/id` komutu yalnızca `TELEGRAM_CHAT_ID` boşken veya production dışı ortamda kabul edilir (ADR-010).
 *
 * @param {{ telegramChatId?: string, isProduction?: boolean }} config
 * @returns {import('grammy').MiddlewareFn<import('grammy').Context>}
 */
export function createAuthMiddleware(config) {
  const allowedChatId = config?.telegramChatId ? String(config.telegramChatId) : '';
  const isProduction = Boolean(config?.isProduction);

  return async (ctx, next) => {
    const chatId = ctx.chat?.id;
    const isAuthorized = Boolean(allowedChatId) && chatId !== undefined && String(chatId) === allowedChatId;
    if (isAuthorized) {
      await next();
      return;
    }

    const messageText = typeof ctx.message?.text === 'string' ? ctx.message.text : '';
    const isIdCommand = ID_COMMAND_RE.test(messageText);
    const allowUnauthId = !allowedChatId || !isProduction;

    if (isIdCommand && allowUnauthId) {
      await next();
    }
  };
}

/**
 * Komutu gönderen kullanıcının grup yöneticisi (veya yapılandırılmış ek yönetici) olup olmadığını kontrol eder.
 * Özel sohbette (`private`, yetki middleware'i `TELEGRAM_CHAT_ID` eşleşmesini doğrulamışsa) sahibi yetkili kabul eder.
 * Grup/supergroup'ta önce `getChatAdministrators` (bot yönetici olmasa da çalışır), olmazsa `getChatMember` dener.
 * API hatası veya eksik bilgi durumunda uyarı loglayıp fail-closed (`false`) döner (ADR-020).
 *
 * @param {import('grammy').Context} ctx
 * @param {{ telegramAdminIds?: string[] }} [config]
 * @param {{ warn?: Function }} [logger]
 * @returns {Promise<boolean>}
 */
export async function isGroupAdmin(ctx, config, logger = log) {
  const userId = ctx?.from?.id;
  if (
    userId !== undefined &&
    Array.isArray(config?.telegramAdminIds) &&
    config.telegramAdminIds.includes(String(userId))
  ) {
    return true;
  }

  // Anonim grup yöneticisi (GroupAnonymousBot, senderChat.id === chat.id)
  if (
    ctx?.from?.username === 'GroupAnonymousBot' &&
    ctx?.senderChat?.id !== undefined &&
    String(ctx.senderChat.id) === String(ctx?.chat?.id)
  ) {
    return true;
  }

  if (!ctx?.chat?.id || userId === undefined) {
    return false;
  }

  // Özel sohbet: yetki middleware'i TELEGRAM_CHAT_ID eşleşmesini zaten doğruladı.
  if (ctx?.chat?.type === 'private' && String(ctx.chat.id) === String(userId)) {
    return true;
  }

  let lastError = null;
  const hasGetAdmins =
    typeof ctx.getChatAdministrators === 'function' ||
    typeof ctx.api?.getChatAdministrators === 'function';

  if (hasGetAdmins) {
    try {
      const admins =
        typeof ctx.getChatAdministrators === 'function'
          ? await ctx.getChatAdministrators()
          : await ctx.api.getChatAdministrators(ctx.chat.id);
      if (Array.isArray(admins)) {
        return admins.some(
          (member) =>
            String(member?.user?.id) === String(userId) &&
            (member?.status === 'creator' || member?.status === 'administrator'),
        );
      }
    } catch (err) {
      lastError = err;
    }
  }

  const hasGetMember =
    typeof ctx.getChatMember === 'function' || typeof ctx.api?.getChatMember === 'function';

  if (hasGetMember) {
    try {
      const member =
        typeof ctx.getChatMember === 'function'
          ? await ctx.getChatMember(userId)
          : await ctx.api.getChatMember(ctx.chat.id, userId);
      const status = member?.status;
      return status === 'creator' || status === 'administrator';
    } catch (err) {
      lastError = err;
    }
  }

  if (lastError) {
    logger?.warn?.('admin_check_failed', {
      error: lastError,
      chatType: ctx?.chat?.type,
    });
  }

  return false;
}
