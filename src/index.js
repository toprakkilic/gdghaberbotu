import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config/index.js';
import { log } from './services/logger.js';
import { createBotStorage } from './services/botStorage.js';
import { createDraftService } from './services/draftService.js';
import { createNotifier } from './services/notifier.js';
import { createSourcesService } from './services/sourcesService.js';
import { createChannels } from './channels/index.js';
import { createEmailChannel } from './channels/emailChannel.js';
import { createTelegramChannel } from './channels/telegramChannel.js';
import { BOT_COMMANDS } from './bot/commands.js';
import { createBot } from './bot/createBot.js';
import { createScheduler } from './scheduler.js';

process.on('unhandledRejection', (reason) => {
  log.error('unhandled_rejection', { error: reason });
});

process.on('uncaughtException', (err) => {
  log.error('uncaught_exception', { error: err });
  process.exit(1);
});

async function main() {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    log.error('config_error', { message: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  }

  // Kişi A'nın generateDraft fonksiyonu da aynı SQLite dosyasını kullansın.
  process.env.DB_PATH = config.dbPath;
  if (config.dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
  }

  const sourcesService = createSourcesService({
    sourcesPath: config.sourcesPath,
    logger: log,
  });
  await sourcesService.ensureInitialized();

  for (const warning of config.warnings) {
    log.warn('config_warning', { message: warning });
  }

  if (config.idOnlyMode) {
    log.warn('id_only_mode', {
      message: 'TELEGRAM_CHAT_ID boş; bot yalnızca /id modunda çalışıyor.',
    });
  }

  const storage = createBotStorage(config.dbPath, { timeZone: config.timezone });

  /** @type {import('grammy').Bot} */
  let bot;
  const botApi = {
    sendMessage: (...args) => bot.api.sendMessage(...args),
    editMessageText: (...args) => bot.api.editMessageText(...args),
  };

  const telegramChannel = createTelegramChannel({
    api: botApi,
    chatId: config.telegramChatId,
    storage,
    timezone: config.timezone,
    logger: log,
  });

  const telegramEnabled = config.channels.telegram.enabled !== false;
  const draftService = createDraftService({
    storage,
    config,
    logger: log,
    onLate: async ({ draft, key }) => {
      if (!config.telegramChatId || !telegramEnabled) return;
      await telegramChannel.send(draft, { key, late: true });
    },
  });

  const emailChannel = config.channels.email.enabled
    ? createEmailChannel({
        apiKey: config.brevoApiKey,
        from: config.channels.email.from,
        to: config.channels.email.to,
        logger: log,
      })
    : null;

  const channels = createChannels({
    telegram: telegramEnabled ? telegramChannel : null,
    email: emailChannel,
    logger: log,
  });
  const notifier = createNotifier({
    sendMessage: (text) => telegramChannel.sendRaw(text),
    logger: log,
  });

  /** @type {ReturnType<typeof createScheduler> | null} */
  let scheduler = null;
  if (!config.idOnlyMode) {
    const interrupted = storage.markInterruptedRuns();
    if (interrupted > 0) {
      log.warn('interrupted_runs_marked', { count: interrupted });
    }
    scheduler = createScheduler({
      config,
      storage,
      draftService,
      channels,
      notifier,
      logger: log,
    });
    scheduler.start();
  }

  bot = createBot({
    config,
    logger: log,
    draftService,
    telegramChannel,
    storage,
    scheduler,
    sourcesService,
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('bot_stopping', { signal });
    scheduler?.stop();
    try {
      await bot.stop();
    } catch (err) {
      log.error('bot_stop_error', { error: err });
    }
    try {
      await draftService.waitForActive(10000);
    } catch (err) {
      log.error('draft_wait_error', { error: err });
    } finally {
      try {
        storage.close();
      } catch (err) {
        log.error('storage_close_error', { error: err });
      }
      process.exit(0);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  log.info('bot_starting', {
    nodeEnv: config.nodeEnv,
    timezone: config.timezone,
    schedule: config.schedule,
    scheduleOverridden: config.scheduleOverridden,
    idOnlyMode: config.idOnlyMode,
    telegramEnabled,
    emailEnabled: config.channels.email.enabled,
  });

  await bot.start({
    onStart: async () => {
      try {
        await bot.api.setMyCommands(BOT_COMMANDS);
      } catch (err) {
        log.warn('set_my_commands_failed', { error: err });
      }
      log.info('bot_started', {
        nextRun: scheduler?.getNextRun()?.toISOString() ?? null,
      });
      if (scheduler) {
        void scheduler.runCatchUpIfNeeded().catch((err) => {
          log.error('scheduler_catchup_error', { error: err });
        });
      }
    },
  });
}

main().catch((err) => {
  log.error('fatal_startup_error', { error: err });
  process.exit(1);
});
