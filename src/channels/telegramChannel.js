import { buildDraftKeyboard } from '../bot/keyboard.js';
import { log } from '../services/logger.js';
import { renderTelegramHtml } from '../services/render.js';
import { getLocalTime } from '../services/time.js';

const EMPTY_INLINE_KEYBOARD = { inline_keyboard: [] };
const LINK_PREVIEW_DISABLED = { is_disabled: true };

/**
 * Hatanın Telegram "message is not modified" yanıtı olup olmadığını kontrol eder.
 *
 * @param {unknown} err
 * @returns {boolean}
 */
export function isMessageNotModifiedError(err) {
  const anyErr = /** @type {any} */ (err);
  const description = String(anyErr?.description ?? '').toLowerCase();
  const message = String(anyErr?.message ?? err ?? '').toLowerCase();
  return description.includes('message is not modified') || message.includes('message is not modified');
}

/**
 * Telegram gönderim, düzenleme, paylaşım ve kapatma işlemlerini saran kanal adapter'ı.
 * Tüm HTML gönderimlerinde `parse_mode: 'HTML'` ve kapalı link önizlemesi kullanır (ADR-001, ADR-002).
 *
 * @param {{
 *   api: { sendMessage: Function, editMessageText: Function },
 *   chatId: string | number,
 *   storage?: import('../services/botStorage.js').BotStorage,
 *   timezone?: string,
 *   clock?: () => Date,
 *   logger?: { info: Function, warn: Function, error: Function }
 * }} options
 */
export function createTelegramChannel({
  api,
  chatId,
  storage,
  timezone = 'Europe/Istanbul',
  clock = () => new Date(),
  logger = log,
}) {
  /**
   * Var olan bir Telegram mesajını HTML olarak düzenler; "message is not modified" hatasını yutar.
   *
   * @param {string | number} targetChatId
   * @param {number} messageId
   * @param {string} html
   * @param {{ replyMarkup?: any }} [options]
   */
  async function editMessage(targetChatId, messageId, html, { replyMarkup } = {}) {
    /** @type {Record<string, any>} */
    const editOptions = {
      parse_mode: 'HTML',
      link_preview_options: LINK_PREVIEW_DISABLED,
    };
    if (replyMarkup !== undefined) {
      editOptions.reply_markup = replyMarkup;
    }

    try {
      return await api.editMessageText(targetChatId, messageId, html, editOptions);
    } catch (err) {
      if (isMessageNotModifiedError(err)) {
        logger.info('telegram_message_not_modified', {
          chatId: String(targetChatId),
          messageId,
        });
        return null;
      }
      throw err;
    }
  }

  /**
   * Taslağı yeni bir Telegram mesajı olarak gönderir; `key` ve `storage` varsa mesajı kayda bağlar.
   *
   * @param {import('../content/index.js').Draft} draft
   * @param {{ key?: number, late?: boolean }} [options]
   */
  async function send(draft, { key, late = false } = {}) {
    const html = renderTelegramHtml(draft, { lateNote: late });
    /** @type {Record<string, any>} */
    const sendOptions = {
      parse_mode: 'HTML',
      link_preview_options: LINK_PREVIEW_DISABLED,
    };
    if (key !== undefined && key !== null) {
      sendOptions.reply_markup = buildDraftKeyboard(key, draft);
    }

    const sent = await api.sendMessage(chatId, html, sendOptions);
    if (key !== undefined && key !== null && storage) {
      storage.attachMessage(key, String(sent?.chat?.id ?? chatId), sent.message_id);
    }
    return sent;
  }

  /**
   * Yer tutucu veya bildirim gibi düz/özel seçenekli mesaj gönderir; link önizlemesi varsayılan olarak kapalıdır.
   *
   * @param {string} text
   * @param {Record<string, any>} [options]
   */
  async function sendRaw(text, options = {}) {
    return api.sendMessage(chatId, text, {
      ...options,
      link_preview_options: {
        ...LINK_PREVIEW_DISABLED,
        ...(options.link_preview_options ?? {}),
      },
    });
  }

  /**
   * Kayıtlı taslağın mesajını verilen taslak ve render seçenekleriyle klavyesiyle birlikte günceller.
   *
   * @param {number} key
   * @param {import('../content/index.js').Draft | undefined} draft
   * @param {{
   *   sharedBy?: string,
   *   sharedAt?: string,
   *   closedNote?: boolean,
   *   lateNote?: boolean,
   *   slowNotice?: boolean
   * }} [options]
   */
  async function update(key, draft, options = {}) {
    const record = storage?.getDraft(key);
    if (!record || record.chat_id === null || record.message_id === null) {
      logger.warn('telegram_draft_message_missing', { key, action: 'update' });
      return null;
    }

    const targetDraft = draft ?? record.draft;
    const html = renderTelegramHtml(targetDraft, options);
    const replyMarkup = buildDraftKeyboard(key, targetDraft);
    return editMessage(record.chat_id, record.message_id, html, { replyMarkup });
  }

  /**
   * Verilen yer tutucu mesajı taslağa ve inline klavyesine dönüştürür; mesajı kayda bağlar.
   *
   * @param {number} key
   * @param {import('../content/index.js').Draft} draft
   * @param {string | number} targetChatId
   * @param {number} messageId
   * @param {Parameters<typeof renderTelegramHtml>[1]} [options]
   */
  async function replaceWithDraft(key, draft, targetChatId, messageId, options = {}) {
    const html = renderTelegramHtml(draft, options);
    const replyMarkup = buildDraftKeyboard(key, draft);
    const edited = await editMessage(targetChatId, messageId, html, { replyMarkup });
    if (storage) {
      storage.attachMessage(key, String(targetChatId), messageId);
    }
    return edited;
  }

  /**
   * Taslak mesajına paylaşım notunu ekler ve inline klavyeyi kaldırır.
   *
   * @param {number} key
   * @param {string} userName
   */
  async function markShared(key, userName) {
    const record = storage?.getDraft(key);
    if (!record || record.chat_id === null || record.message_id === null) {
      logger.warn('telegram_draft_message_missing', { key, action: 'markShared' });
      return null;
    }

    const sharedAt = getLocalTime(clock(), timezone);
    const html = renderTelegramHtml(record.draft, { sharedBy: userName, sharedAt });
    return editMessage(record.chat_id, record.message_id, html, {
      replyMarkup: EMPTY_INLINE_KEYBOARD,
    });
  }

  /**
   * Taslak mesajına "bugünün haberi paylaşıldı" notunu ekler ve klavyeyi kaldırır (ADR-014).
   * Mesajın silinmiş olması gibi Telegram hatalarını yakalayıp loglar.
   *
   * @param {number} key
   */
  async function close(key) {
    const record = storage?.getDraft(key);
    if (!record || record.chat_id === null || record.message_id === null) {
      logger.warn('telegram_draft_message_missing', { key, action: 'close' });
      return null;
    }

    const html = renderTelegramHtml(record.draft, { closedNote: true });
    try {
      return await editMessage(record.chat_id, record.message_id, html, {
        replyMarkup: EMPTY_INLINE_KEYBOARD,
      });
    } catch (err) {
      logger.warn('telegram_close_failed', {
        key,
        chatId: record.chat_id,
        messageId: record.message_id,
        error: err,
      });
      return null;
    }
  }

  return {
    send,
    sendRaw,
    update,
    replaceWithDraft,
    markShared,
    close,
    editMessage,
  };
}
