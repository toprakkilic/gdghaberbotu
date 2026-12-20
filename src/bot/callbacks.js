import { classifyError } from '../services/errors.js';
import { log } from '../services/logger.js';

export const CALLBACK_DATA_PATTERN = /^(rw|nx|ok):(\d+)$/;

const INVALID_DRAFT_MESSAGE = 'Bu taslak artık geçerli değil.';
const ACTIONABLE_STATUSES = new Set(['pending', 'late']);
const VALID_ACTIONS = new Set(['rw', 'nx', 'ok']);

/**
 * `ctx.match` veya `ctx.callbackQuery.data` üzerinden callback eylemini ve sayısal `key` değerini ayrıştırır.
 *
 * @param {import('grammy').Context} ctx
 * @returns {{ action: 'rw'|'nx'|'ok', key: number } | null}
 */
function parseCallbackData(ctx) {
  const rawMatch =
    ctx.match && typeof ctx.match === 'object'
      ? ctx.match
      : CALLBACK_DATA_PATTERN.exec(String(ctx.callbackQuery?.data ?? ''));

  if (!rawMatch) return null;

  const action = String(rawMatch[1] ?? '');
  const keyText = String(rawMatch[2] ?? '');
  if (!VALID_ACTIONS.has(action) || !/^\d+$/.test(keyText)) {
    return null;
  }

  const key = Number(keyText);
  if (!Number.isSafeInteger(key) || key <= 0) {
    return null;
  }

  return { action: /** @type {'rw'|'nx'|'ok'} */ (action), key };
}

/**
 * `ctx.from` alanından paylaşan kullanıcının görünen adını çıkarır.
 *
 * @param {import('grammy').Context['from']} from
 * @returns {string}
 */
function resolveSharedBy(from) {
  const firstName = from?.first_name?.trim() ?? '';
  const lastName = from?.last_name?.trim() ?? '';
  const fullName = [firstName, lastName].filter(Boolean).join(' ');
  if (fullName) return fullName;

  const username = from?.username?.trim() ?? '';
  if (username) return username;

  return 'Bilinmeyen kullanıcı';
}

/**
 * Inline buton callback işleyicisini (`rw`, `nx`, `ok`) oluşturur (ADR-002, ADR-003, ADR-011, ADR-014, ADR-017).
 *
 * @param {{
 *   storage: import('../services/botStorage.js').BotStorage,
 *   draftService: ReturnType<typeof import('../services/draftService.js').createDraftService>,
 *   telegramChannel: ReturnType<typeof import('../channels/telegramChannel.js').createTelegramChannel>,
 *   logger?: { info: Function, warn: Function, error: Function }
 * }} deps
 */
export function createCallbackHandler({ storage, draftService, telegramChannel, logger = log }) {
  /**
   * Telegram callback yanıtını güvenli biçimde gönderir; ağ/süre aşımı hataları loglanır.
   *
   * @param {import('grammy').Context} ctx
   * @param {Parameters<import('grammy').Context['answerCallbackQuery']>[0]} options
   */
  async function safeAnswer(ctx, options) {
    try {
      await ctx.answerCallbackQuery(options);
    } catch (err) {
      logger.warn('callback_answer_failed', { error: err });
    }
  }

  /**
   * `rw` (Yeniden yaz) veya `nx` (Başka haber) eylemini işler.
   *
   * @param {import('grammy').Context} ctx
   * @param {'rw'|'nx'} action
   * @param {number} key
   * @param {import('../services/botStorage.js').DraftRecord} record
   */
  async function handleRegenerate(ctx, action, key, record) {
    const answerText = action === 'rw' ? '✍️ Yeniden yazılıyor…' : '🔄 Başka haber aranıyor…';
    await safeAnswer(ctx, { text: answerText });

    let slowShown = false;
    const onSlow = async () => {
      const current = storage.getDraft(key);
      if (!current || !ACTIONABLE_STATUSES.has(current.status)) return;
      slowShown = true;
      try {
        await telegramChannel.update(key, current.draft, {
          slowNotice: true,
          lateNote: current.status === 'late',
        });
      } catch (slowErr) {
        logger.warn('callback_slow_edit_failed', { action, key, error: slowErr });
      }
    };

    const runOptions =
      action === 'rw'
        ? { trigger: /** @type {const} */ ('button'), sameItemId: record.draft_id, parentKey: key, onSlow }
        : { trigger: /** @type {const} */ ('button'), excludeIds: storage.chain(key), parentKey: key, onSlow };

    let result;
    try {
      result = await draftService.run(runOptions);
    } catch (err) {
      const classified = /** @type {any} */ (err)?.classified ?? classifyError(err);
      logger.error('callback_draft_failed', {
        action,
        key,
        code: classified.code,
        error: err,
      });

      if (slowShown) {
        const current = storage.getDraft(key);
        if (current && ACTIONABLE_STATUSES.has(current.status)) {
          try {
            await telegramChannel.update(key, current.draft, {
              lateNote: current.status === 'late',
            });
          } catch (restoreErr) {
            logger.warn('callback_restore_failed', { action, key, error: restoreErr });
          }
        }
      }

      try {
        await telegramChannel.sendRaw(classified.userMessage);
      } catch (notifyErr) {
        logger.error('callback_notify_failed', {
          action,
          key,
          code: classified.code,
          error: notifyErr,
        });
      }
      return;
    }

    const latest = storage.getDraft(key);
    const draftDay = latest?.day ?? record.day;
    const alreadySharedToday = Boolean(draftDay && storage.hasSharedForDay?.(draftDay));
    if ((latest && (latest.status === 'shared' || latest.status === 'closed')) || alreadySharedToday) {
      storage.setStatus(result.key, 'closed');
      logger.warn('callback_draft_closed_concurrent_share', {
        action,
        key,
        newKey: result.key,
        status: latest?.status ?? null,
        alreadySharedToday,
      });
      try {
        await telegramChannel.sendRaw('ℹ️ Bugünün haberi paylaşıldı.');
      } catch (notifyErr) {
        logger.warn('callback_closed_notify_failed', {
          action,
          key,
          newKey: result.key,
          error: notifyErr,
        });
      }
      return;
    }

    if (latest && !ACTIONABLE_STATUSES.has(latest.status)) {
      logger.warn('callback_old_draft_no_longer_actionable', {
        action,
        key,
        newKey: result.key,
        status: latest.status,
      });
      try {
        await telegramChannel.send(result.draft, { key: result.key });
      } catch (sendErr) {
        logger.error('callback_send_replacement_failed', {
          action,
          key,
          newKey: result.key,
          error: sendErr,
        });
      }
      return;
    }

    const oldChatId = latest?.chat_id ?? record.chat_id;
    const oldMessageId = latest?.message_id ?? record.message_id;

    if (oldChatId !== null && oldMessageId !== null) {
      try {
        await telegramChannel.replaceWithDraft(result.key, result.draft, oldChatId, oldMessageId);
        storage.setStatus(key, 'replaced');
        return;
      } catch (editErr) {
        logger.error('callback_replace_failed', {
          action,
          key,
          newKey: result.key,
          chatId: oldChatId,
          messageId: oldMessageId,
          error: editErr,
        });
      }
    } else {
      logger.warn('callback_old_message_missing', { action, key, newKey: result.key });
    }

    try {
      await telegramChannel.send(result.draft, { key: result.key });
    } catch (sendErr) {
      logger.error('callback_send_replacement_failed', {
        action,
        key,
        newKey: result.key,
        error: sendErr,
      });
    }
  }

  /**
   * `ok` (Paylaşıldı) eylemini işler.
   * ADR-017: `markDraftAsSent` çağrılmaz.
   * ADR-014: Aynı günün diğer `pending` ve `late` taslakları kapatılır.
   *
   * @param {import('grammy').Context} ctx
   * @param {number} key
   */
  async function handleShared(ctx, key) {
    // İlk await öncesinde durumu yeniden kontrol edip eşzamanlı ikinci tıklamayı engelle.
    const latest = storage.getDraft(key);
    if (!latest || !ACTIONABLE_STATUSES.has(latest.status)) {
      await safeAnswer(ctx, { text: INVALID_DRAFT_MESSAGE, show_alert: false });
      return;
    }

    const sharedBy = resolveSharedBy(ctx.from);
    storage.setStatus(key, 'shared', sharedBy);

    try {
      await telegramChannel.markShared(key, sharedBy);
    } catch (markErr) {
      logger.error('callback_mark_shared_failed', { key, error: markErr });
    }

    await safeAnswer(ctx, { text: '✅ Paylaşıldı olarak işaretlendi.' });

    const others = storage.pendingForDay(latest.day).filter((other) => other.key !== key);
    for (const other of others) {
      storage.setStatus(other.key, 'closed');
      try {
        await telegramChannel.close(other.key);
      } catch (closeErr) {
        logger.warn('callback_close_other_failed', {
          sharedKey: key,
          closedKey: other.key,
          error: closeErr,
        });
      }
    }
  }

  /**
   * @param {import('grammy').Context} ctx
   * @returns {Promise<void>}
   */
  return async function handleCallback(ctx) {
    const parsed = parseCallbackData(ctx);
    if (!parsed) {
      await safeAnswer(ctx, { text: INVALID_DRAFT_MESSAGE, show_alert: false });
      return;
    }

    const { action, key } = parsed;
    const record = storage.getDraft(key);
    if (!record || !ACTIONABLE_STATUSES.has(record.status)) {
      await safeAnswer(ctx, { text: INVALID_DRAFT_MESSAGE, show_alert: false });
      return;
    }

    if (action === 'ok') {
      await handleShared(ctx, key);
      return;
    }

    await handleRegenerate(ctx, action, key, record);
  };
}
