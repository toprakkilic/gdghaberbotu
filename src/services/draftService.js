import { generateDraft } from '../content/index.js';
import { BusyError, HardTimeoutError, RateLimitError, classifyError } from './errors.js';
import { log } from './logger.js';
import { getLocalDay } from './time.js';

const DEFAULT_SLOW_NOTICE_MS = 45000;
const DEFAULT_HARD_TIMEOUT_MS = 180000;
const DEFAULT_RETRY_DELAY_MS = 120000;
const DEFAULT_TIME_ZONE = 'Europe/Istanbul';

/**
 * Ham hata mesajını string olarak döndürür (log ve `runs.error` için).
 * @param {unknown} err
 * @returns {string}
 */
function rawErrorMessage(err) {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * Hata nesnesine `classified` bilgisini iliştirir; nesne değilse veya dondurulmuşsa yeni Error ile sarar.
 * @param {unknown} err
 * @param {import('./errors.js').ClassifiedError} classified
 * @returns {Error & { classified: import('./errors.js').ClassifiedError }}
 */
function attachClassified(err, classified) {
  if (err && typeof err === 'object') {
    try {
      const target = /** @type {any} */ (err);
      target.classified = classified;
      return target;
    } catch {
      // Dondurulmuş veya genişletilemeyen hata nesnesi olabilir.
    }
  }
  const wrapped = /** @type {Error & { classified: import('./errors.js').ClassifiedError }} */ (
    new Error(rawErrorMessage(err))
  );
  wrapped.classified = classified;
  return wrapped;
}

/**
 * `onMetrics` nesnesinden ve (varsa) taslaktan çalışma metriklerini çıkarır.
 * @param {any} metrics
 * @param {any} [draft]
 */
function extractMetrics(metrics, draft) {
  return {
    draftId: metrics?.selectedId ?? draft?.id ?? null,
    source: metrics?.source ?? draft?.source ?? null,
    totalTokens: metrics?.usage?.totalTokens ?? null,
  };
}

/**
 * `generateDraft` çağrısını mutex (ADR-006), ara durum/sert sınır ve geç teslim (ADR-011),
 * cron için tek tekrar (ADR-013), hata sınıflandırma (ADR-016) ve `runs` kayıtlarıyla sarar.
 *
 * @param {{
 *   storage: import('./botStorage.js').BotStorage,
 *   generate?: typeof generateDraft,
 *   clock?: () => Date,
 *   timers?: { setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout },
 *   config?: {
 *     slowNoticeMs?: number,
 *     hardTimeoutMs?: number,
 *     retryDelayMs?: number,
 *     manualCooldownMs?: number,
 *     dailyManualLimit?: number,
 *     timezone?: string,
 *     dbPath?: string,
 *     sourcesPath?: string
 *   },
 *   logger?: { info: Function, warn: Function, error: Function },
 *   onLate?: (payload: { draft: any, key: number, runId: number, trigger: string }) => unknown | Promise<unknown>
 * }} options
 */
export function createDraftService({
  storage,
  generate = generateDraft,
  clock = () => new Date(),
  timers = { setTimeout, clearTimeout },
  config = {},
  logger = log,
  onLate,
} = {}) {
  const slowNoticeMs = Number.isFinite(config?.slowNoticeMs)
    ? /** @type {number} */ (config.slowNoticeMs)
    : DEFAULT_SLOW_NOTICE_MS;
  const hardTimeoutMs = Number.isFinite(config?.hardTimeoutMs)
    ? /** @type {number} */ (config.hardTimeoutMs)
    : DEFAULT_HARD_TIMEOUT_MS;
  const retryDelayMs = Number.isFinite(config?.retryDelayMs)
    ? /** @type {number} */ (config.retryDelayMs)
    : DEFAULT_RETRY_DELAY_MS;
  const manualCooldownMs =
    Number.isFinite(config?.manualCooldownMs) && /** @type {number} */ (config.manualCooldownMs) >= 0
      ? /** @type {number} */ (config.manualCooldownMs)
      : 0;
  const dailyManualLimit =
    Number.isFinite(config?.dailyManualLimit) && /** @type {number} */ (config.dailyManualLimit) >= 0
      ? /** @type {number} */ (config.dailyManualLimit)
      : 0;
  const timezone = config?.timezone || DEFAULT_TIME_ZONE;

  /** @type {symbol | null} */
  let activeToken = null;
  /** @type {number | null} */
  let lastManualAtMs = null;
  /** @type {Set<Promise<unknown>>} */
  const activeTasks = new Set();

  /**
   * `storage.finishRun` hatasının double-fault olarak süreci düşürmesini veya akışı bozmasını önler.
   * @param {number} runId
   * @param {Parameters<import('./botStorage.js').BotStorage['finishRun']>[1]} fields
   */
  function safeFinishRun(runId, fields) {
    try {
      storage.finishRun(runId, fields);
    } catch (finishErr) {
      logger.error('finish_run_failed', { runId, error: finishErr });
    }
  }

  /**
   * @param {number} ms
   * @returns {Promise<void>}
   */
  function delay(ms) {
    return new Promise((resolve) => {
      timers.setTimeout(resolve, ms);
    });
  }

  /**
   * @param {{
   *   trigger: import('./botStorage.js').DraftTrigger,
   *   attempt: number,
   *   sameItemId?: string,
   *   excludeIds?: string[],
   *   parentKey?: number | null,
   *   onSlow?: () => unknown
   * }} params
   * @returns {Promise<{ draft: any, key: number, runId: number }>}
   */
  function runAttempt({ trigger, attempt, sameItemId, excludeIds, parentKey = null, onSlow }) {
    const startedDate = clock();
    const startedAt = startedDate.toISOString();
    const startedMs = startedDate.getTime();

    // Mutex kontrolü (ADR-006)
    if (activeToken !== null) {
      const runId = storage.startRun({ trigger, attempt, startedAt });
      const busyErr = new BusyError();
      const classified = classifyError(busyErr);
      const wrapped = attachClassified(busyErr, classified);
      safeFinishRun(runId, {
        status: 'error',
        finishedAt: clock().toISOString(),
        errorCode: classified.code,
        error: busyErr.message,
      });
      logger.warn('draft_run', {
        runId,
        trigger,
        attempt,
        status: 'error',
        late: false,
        errorCode: classified.code,
        error: busyErr,
        durationMs: 0,
      });
      return Promise.reject(wrapped);
    }

    const isManual = trigger === 'command' || trigger === 'button';
    if (isManual) {
      if (manualCooldownMs > 0) {
        let lastMs = lastManualAtMs;
        if (lastMs === null) {
          const prevManual = storage.lastManualRun?.();
          const prevTs = prevManual?.finished_at || prevManual?.started_at;
          lastMs = prevTs ? Date.parse(prevTs) : Number.NaN;
        }
        const elapsed = clock().getTime() - lastMs;
        if (Number.isFinite(lastMs) && elapsed >= 0 && elapsed < manualCooldownMs) {
          const retryAfterSec = Math.ceil((manualCooldownMs - elapsed) / 1000);
          const rateErr = new RateLimitError(
            `Manuel istek bekleme süresi aktif (${retryAfterSec} sn).`,
            { reason: 'cooldown', retryAfterSec },
          );
          const classified = classifyError(rateErr);
          const wrapped = attachClassified(rateErr, classified);
          logger.warn('draft_rate_limited', { trigger, reason: 'cooldown', retryAfterSec });
          return Promise.reject(wrapped);
        }
      }

      if (dailyManualLimit > 0) {
        const used = storage.countManualRunsForDay?.(getLocalDay(clock(), timezone), timezone) ?? 0;
        if (used >= dailyManualLimit) {
          const rateErr = new RateLimitError(
            `Günlük manuel taslak limitine ulaşıldı (${used}/${dailyManualLimit}).`,
            { reason: 'daily_limit', limit: dailyManualLimit },
          );
          const classified = classifyError(rateErr);
          const wrapped = attachClassified(rateErr, classified);
          logger.warn('draft_rate_limited', {
            trigger,
            reason: 'daily_limit',
            used,
            limit: dailyManualLimit,
          });
          return Promise.reject(wrapped);
        }
      }
    }

    const runId = storage.startRun({ trigger, attempt, startedAt });
    const token = Symbol('draft_run');
    activeToken = token;
    if (isManual) {
      lastManualAtMs = clock().getTime();
    }
    const releaseLock = () => {
      if (activeToken === token) {
        activeToken = null;
        if (isManual) {
          lastManualAtMs = clock().getTime();
        }
      }
    };

    /** @type {any} */
    let capturedMetrics = null;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let slowTimer;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let hardTimer;
    let settled = false;
    let timedOut = false;

    const clearTimers = () => {
      if (slowTimer !== undefined) {
        timers.clearTimeout(slowTimer);
        slowTimer = undefined;
      }
      if (hardTimer !== undefined) {
        timers.clearTimeout(hardTimer);
        hardTimer = undefined;
      }
    };

    /** @type {Record<string, any>} */
    const generateOpts = {
      onMetrics: (metrics) => {
        capturedMetrics = metrics;
      },
    };
    if (sameItemId !== undefined) generateOpts.sameItemId = sameItemId;
    if (excludeIds !== undefined) generateOpts.excludeIds = excludeIds;
    if (config?.dbPath) generateOpts.dbPath = config.dbPath;
    if (config?.sourcesPath) generateOpts.sourcesPath = config.sourcesPath;

    return new Promise((resolve, reject) => {
      slowTimer = timers.setTimeout(() => {
        slowTimer = undefined;
        if (settled || timedOut) return;
        try {
          const result = onSlow?.();
          if (result && typeof (/** @type {any} */ (result).then) === 'function') {
            /** @type {Promise<unknown>} */ (result).catch((slowErr) => {
              logger.warn('draft_slow_notice_failed', { runId, trigger, attempt, error: slowErr });
            });
          }
        } catch (slowErr) {
          logger.warn('draft_slow_notice_failed', { runId, trigger, attempt, error: slowErr });
        }
      }, slowNoticeMs);

      hardTimer = timers.setTimeout(() => {
        hardTimer = undefined;
        if (settled) return;
        timedOut = true;
        clearTimers();

        const timeoutErr = new HardTimeoutError();
        const classified = classifyError(timeoutErr);
        const wrapped = attachClassified(timeoutErr, classified);
        const timeoutDate = clock();
        const durationMs = Math.max(0, timeoutDate.getTime() - startedMs);
        const metrics = extractMetrics(capturedMetrics);

        try {
          safeFinishRun(runId, {
            status: 'error',
            finishedAt: timeoutDate.toISOString(),
            draftId: metrics.draftId,
            source: metrics.source,
            totalTokens: metrics.totalTokens,
            errorCode: classified.code,
            error: timeoutErr.message,
          });
        } finally {
          releaseLock();
        }

        logger.error('draft_run', {
          runId,
          trigger,
          attempt,
          status: 'error',
          late: false,
          draftId: metrics.draftId,
          source: metrics.source,
          totalTokens: metrics.totalTokens,
          errorCode: classified.code,
          error: timeoutErr,
          durationMs,
        });

        reject(wrapped);
      }, hardTimeoutMs);

      let genPromise;
      try {
        genPromise = Promise.resolve(generate(generateOpts));
      } catch (syncErr) {
        genPromise = Promise.reject(syncErr);
      }

      const bgTask = genPromise.then(
        async (draft) => {
          const finishDate = clock();
          const finishedAt = finishDate.toISOString();
          const durationMs = Math.max(0, finishDate.getTime() - startedMs);
          const day = getLocalDay(finishDate, timezone);
          const { draftId, source, totalTokens } = extractMetrics(capturedMetrics, draft);

          if (!timedOut) {
            settled = true;
            clearTimers();
            try {
              const key = storage.saveDraft({
                draft,
                day,
                trigger,
                parentKey,
                status: 'pending',
              });
              safeFinishRun(runId, {
                status: 'ok',
                finishedAt,
                draftId,
                source,
                totalTokens,
              });
              logger.info('draft_run', {
                runId,
                key,
                trigger,
                attempt,
                status: 'ok',
                late: false,
                draftId,
                source,
                totalTokens,
                durationMs,
              });
              resolve({ draft, key, runId });
            } catch (saveErr) {
              const classified = classifyError(saveErr);
              const wrapped = attachClassified(saveErr, classified);
              safeFinishRun(runId, {
                status: 'error',
                finishedAt,
                draftId,
                source,
                totalTokens,
                errorCode: classified.code,
                error: rawErrorMessage(saveErr),
              });
              logger.error('draft_run', {
                runId,
                trigger,
                attempt,
                status: 'error',
                late: false,
                draftId,
                source,
                totalTokens,
                errorCode: classified.code,
                error: saveErr,
                durationMs,
              });
              reject(wrapped);
            } finally {
              releaseLock();
            }
            return;
          }

          // Geç gelen sonuç (ADR-011): çöpe atma, 'late' olarak kaydet ve bildir.
          let key = null;
          try {
            key = storage.saveDraft({
              draft,
              day,
              trigger,
              parentKey,
              status: 'late',
            });
            safeFinishRun(runId, {
              status: 'ok',
              finishedAt,
              draftId,
              source,
              totalTokens,
            });
            logger.info('draft_run', {
              runId,
              key,
              trigger,
              attempt,
              status: 'ok',
              late: true,
              draftId,
              source,
              totalTokens,
              durationMs,
            });
          } catch (lateErr) {
            const classified = classifyError(lateErr);
            logger.error('draft_late_save_failed', {
              runId,
              trigger,
              attempt,
              draftId,
              source,
              totalTokens,
              errorCode: classified.code,
              error: lateErr,
              durationMs,
            });
            return;
          }

          try {
            await onLate?.({ draft, key, runId, trigger });
          } catch (lateCbErr) {
            logger.error('draft_late_callback_failed', {
              runId,
              key,
              trigger,
              attempt,
              error: lateCbErr,
            });
          }
        },
        (err) => {
          const failDate = clock();
          const finishedAt = failDate.toISOString();
          const durationMs = Math.max(0, failDate.getTime() - startedMs);
          const { draftId, source, totalTokens } = extractMetrics(capturedMetrics);
          const classified = classifyError(err);

          if (!timedOut) {
            settled = true;
            clearTimers();
            const wrapped = attachClassified(err, classified);
            try {
              safeFinishRun(runId, {
                status: 'error',
                finishedAt,
                draftId,
                source,
                totalTokens,
                errorCode: classified.code,
                error: rawErrorMessage(err),
              });
              logger.error('draft_run', {
                runId,
                trigger,
                attempt,
                status: 'error',
                late: false,
                draftId,
                source,
                totalTokens,
                errorCode: classified.code,
                error: err,
                durationMs,
              });
            } finally {
              releaseLock();
            }
            reject(wrapped);
            return;
          }

          // Zaman aşımı sonrası arka plan hatası: unhandledRejection oluşmasını önle.
          safeFinishRun(runId, {
            status: 'error',
            finishedAt,
            draftId,
            source,
            totalTokens,
            errorCode: classified.code,
            error: rawErrorMessage(err),
          });
          logger.error('draft_run', {
            runId,
            trigger,
            attempt,
            status: 'error',
            late: true,
            draftId,
            source,
            totalTokens,
            errorCode: classified.code,
            error: err,
            durationMs,
          });
        },
      );

      const tracked = bgTask.finally(() => {
        activeTasks.delete(tracked);
      });
      activeTasks.add(tracked);
    });
  }

  /**
   * Yeni bir taslak üretimi başlatır.
   *
   * @param {{
   *   trigger: import('./botStorage.js').DraftTrigger,
   *   sameItemId?: string,
   *   excludeIds?: string[],
   *   parentKey?: number | null,
   *   onSlow?: () => unknown
   * }} opts
   * @returns {Promise<{ draft: any, key: number, runId: number }>}
   */
  async function run({ trigger, sameItemId, excludeIds, parentKey = null, onSlow }) {
    try {
      return await runAttempt({ trigger, attempt: 1, sameItemId, excludeIds, parentKey, onSlow });
    } catch (err) {
      const classified = /** @type {any} */ (err)?.classified ?? classifyError(err);
      const shouldRetry =
        trigger === 'cron' && (classified.transient === true || err instanceof BusyError);
      if (!shouldRetry) {
        throw attachClassified(err, classified);
      }

      logger.warn('draft_retry_scheduled', {
        trigger,
        attempt: 1,
        nextAttempt: 2,
        delayMs: retryDelayMs,
        errorCode: classified.code,
      });
      await delay(retryDelayMs);
      const retryDay = getLocalDay(clock(), timezone);
      if (storage.hasMorningRun?.(retryDay)) {
        logger.info('cron_retry_skipped_already_sent', {
          trigger,
          day: retryDay,
          errorCode: classified.code,
        });
        throw attachClassified(err, classified);
      }
      return await runAttempt({ trigger, attempt: 2, sameItemId, excludeIds, parentKey, onSlow });
    }
  }

  /**
   * Ön plan mutex kilidinin aktif olup olmadığını döndürür.
   * @returns {boolean}
   */
  function isBusy() {
    return activeToken !== null;
  }

  /**
   * Kapanışta (F4) aktif veya arka planda süren üretimleri en fazla `maxMs` kadar bekler (ADR-015).
   * @param {number} [maxMs=10000]
   * @returns {Promise<void>}
   */
  async function waitForActive(maxMs = 10000) {
    if (activeTasks.size === 0) return;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const allDone = Promise.allSettled([...activeTasks]);
    const timeout = new Promise((resolve) => {
      timer = timers.setTimeout(resolve, maxMs);
    });
    try {
      await Promise.race([allDone, timeout]);
    } finally {
      if (timer !== undefined) {
        timers.clearTimeout(timer);
      }
    }
  }

  return { run, isBusy, waitForActive };
}
