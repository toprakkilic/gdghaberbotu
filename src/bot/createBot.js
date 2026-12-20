import { Bot } from 'grammy';
import { createAuthMiddleware } from './auth.js';
import { CALLBACK_DATA_PATTERN, createCallbackHandler } from './callbacks.js';
import { createCommandHandlers } from './commands.js';

/**
 * grammY bot örneğini oluşturur, yetki middleware'ini ilk sıraya bağlar ve komut işleyicilerini kaydeder.
 *
 * @param {{
 *   config: Readonly<Record<string, any>>,
 *   logger: ReturnType<typeof import('../services/logger.js').createLogger>,
 *   draftService?: ReturnType<typeof import('../services/draftService.js').createDraftService>,
 *   telegramChannel?: ReturnType<typeof import('../channels/telegramChannel.js').createTelegramChannel>,
 *   storage?: import('../services/botStorage.js').BotStorage,
 *   scheduler?: { getNextRun: () => Date | null } | null,
 *   sourcesService?: ReturnType<typeof import('../services/sourcesService.js').createSourcesService>,
 *   checkAdmin?: typeof import('./auth.js').isGroupAdmin,
 *   loadSourcesFn?: typeof import('../content/rssCollector.js').loadSources
 * }} deps
 */
export function createBot({
  config,
  logger,
  draftService,
  telegramChannel,
  storage,
  scheduler,
  sourcesService,
  checkAdmin,
  loadSourcesFn,
}) {
  const bot = new Bot(config.telegramBotToken);

  // Yetki kontrolü her zaman ilk middleware olarak çalışır.
  bot.use(createAuthMiddleware(config));

  const handlers = createCommandHandlers({
    config,
    draftService,
    telegramChannel,
    storage,
    scheduler,
    sourcesService,
    checkAdmin,
    loadSourcesFn,
    timezone: config.timezone,
    logger,
  });
  bot.command('id', handlers.handleId);

  if (draftService && telegramChannel) {
    bot.command('taslak', handlers.handleTaslak);
  }

  if (storage) {
    bot.command('durum', handlers.handleDurum);
  }

  bot.command('kaynaklar', handlers.handleKaynaklar);
  bot.command('yardim', handlers.handleYardim);
  bot.command('help', handlers.handleYardim);

  if (sourcesService) {
    bot.command('kaynak_ekle', handlers.handleKaynakEkle);
    bot.command('kaynak_sil', handlers.handleKaynakSil);
    bot.command('kaynak_test', handlers.handleKaynakTest);
  }

  if (storage && draftService && telegramChannel) {
    bot.callbackQuery(
      CALLBACK_DATA_PATTERN,
      createCallbackHandler({ storage, draftService, telegramChannel, logger }),
    );
  }

  bot.catch((err) => {
    logger.error('bot_error', { error: err.error, updateId: err.ctx?.update?.update_id });
  });

  return bot;
}
