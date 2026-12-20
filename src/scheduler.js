import cron from 'node-cron';
import { classifyError } from './services/errors.js';
import { log } from './services/logger.js';
import { getLocalDay, getLocalTime } from './services/time.js';

const DEFAULT_TIME_ZONE = 'Europe/Istanbul';
const DEFAULT_MORNING_START = '09:00';
const DEFAULT_CATCH_UP_UNTIL = '12:00';

/**
 * Açılış telafisi (ADR-013) gerekip gerekmediğini belirleyen saf fonksiyon.
 * `HH:MM` iki haneli sıfır dolgulu olduğu için sözlük sırası doğrudan saat karşılaştırması verir.
 *
 * @param {{
 *   now: Date,
 *   config: { timezone?: string, morningStart?: string, catchUpUntil?: string },
 *   storage: { hasMorningRun: (day: string) => boolean }
 * }} params
 * @returns {boolean}
 */
export function shouldRunCatchUp({ now, config, storage }) {
  const timezone = config.timezone || DEFAULT_TIME_ZONE;
  const morningStart = config.morningStart || DEFAULT_MORNING_START;
  const catchUpUntil = config.catchUpUntil || DEFAULT_CATCH_UP_UNTIL;
  const timeStr = getLocalTime(now, timezone);
  const day = getLocalDay(now, timezone);

  return morningStart <= timeStr && timeStr < catchUpUntil && !storage.hasMorningRun(day);
}

/**
 * Günlük cron görevini ve açılış telafisini yöneten zamanlayıcı oluşturur (ADR-012, ADR-013).
 *
 * @param {{
 *   config: { schedule: string, timezone?: string, morningStart?: string, catchUpUntil?: string, channels?: { telegram?: { enabled?: boolean } } },
 *   storage: { hasMorningRun: (day: string) => boolean },
 *   draftService: { run: (opts: { trigger: 'cron' | 'startup' }) => Promise<{ draft: any, key: number, runId?: number }> },
 *   channels: { broadcast: (draft: any, meta?: any) => Promise<any> },
 *   notifier?: { notifyError: (classified: import('./services/errors.js').ClassifiedError) => Promise<boolean> | unknown },
 *   cronLib?: typeof cron,
 *   clock?: () => Date,
 *   logger?: { info: Function, warn: Function, error: Function }
 * }} deps
 */
export function createScheduler({
  config,
  storage,
  draftService,
  channels,
  notifier,
  cronLib = cron,
  clock = () => new Date(),
  logger = log,
}) {
  /** @type {import('node-cron').ScheduledTask | null} */
  let task = null;

  /**
   * @param {'cron' | 'startup'} trigger
   * @returns {Promise<boolean>}
   */
  async function runScheduled(trigger) {
    let result;
    try {
      result = await draftService.run({ trigger });
    } catch (err) {
      const classified = /** @type {any} */ (err)?.classified ?? classifyError(err);
      if (trigger === 'startup' && classified.code === 'BUSY') {
        logger.warn('scheduled_startup_skipped_busy', {
          trigger,
          code: classified.code,
          error: err,
        });
        return false;
      }
      logger.error('scheduled_draft_failed', {
        trigger,
        code: classified.code,
        error: err,
      });
      try {
        await notifier?.notifyError(classified);
      } catch (notifyErr) {
        logger.error('scheduled_notify_failed', {
          trigger,
          code: classified.code,
          error: notifyErr,
        });
      }
      return false;
    }

    try {
      const results = await channels.broadcast(result.draft, { key: result.key, trigger });
      const telegramFailed = results?.telegram?.status === 'rejected';
      const emailFailed = results?.email?.status === 'rejected';
      if (telegramFailed || emailFailed) {
        logger.error('scheduled_broadcast_failed', {
          trigger,
          key: result.key,
          draftId: result.draft?.id ?? null,
          telegramFailed,
          emailFailed,
        });
      }
      const telegramEnabled = config.channels?.telegram?.enabled !== false;
      if (telegramEnabled && telegramFailed) {
        return false;
      }
    } catch (err) {
      logger.error('scheduled_broadcast_failed', {
        trigger,
        key: result.key,
        draftId: result.draft?.id ?? null,
        error: err,
      });
      return false;
    }

    return true;
  }

  /**
   * Cron görevini başlatır. Zaten başlatılmışsa mevcut görevi döndürür.
   * @returns {import('node-cron').ScheduledTask}
   */
  function start() {
    if (task) {
      return task;
    }
    task = cronLib.schedule(
      config.schedule,
      () => runScheduled('cron'),
      {
        timezone: config.timezone,
        noOverlap: true,
        name: 'morning-draft',
      },
    );
    logger.info('scheduler_started', {
      schedule: config.schedule,
      timezone: config.timezone,
    });
    return task;
  }

  /**
   * Açılış telafisi koşulu sağlanıyorsa `startup` tetikleyicisiyle bir kez üretim + broadcast çalıştırır.
   * @returns {Promise<boolean>} Telafi tetiklendiyse true
   */
  async function runCatchUpIfNeeded() {
    if (!shouldRunCatchUp({ now: clock(), config, storage })) {
      return false;
    }
    logger.info('scheduler_catchup_triggered', { timezone: config.timezone });
    return await runScheduled('startup');
  }

  /**
   * Bir sonraki planlı çalışma zamanını döndürür.
   * @returns {Date | null}
   */
  function getNextRun() {
    return task?.getNextRun?.() ?? null;
  }

  /**
   * Cron görevini durdurur ve temizler.
   */
  function stop() {
    if (!task) return;
    const current = task;
    task = null;
    try {
      current.stop?.();
    } catch (err) {
      logger.warn('scheduler_stop_error', { error: err });
    }
    try {
      current.destroy?.();
    } catch (err) {
      logger.warn('scheduler_destroy_error', { error: err });
    }
  }

  return {
    start,
    runCatchUpIfNeeded,
    getNextRun,
    stop,
  };
}
