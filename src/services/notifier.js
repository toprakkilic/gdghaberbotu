import { log } from './logger.js';

const FALLBACK_USER_MESSAGE = '⚠️ Taslak üretilemedi. Ayrıntılar loglarda.';

/**
 * Gruba yalnızca sınıflandırılmış kullanıcı dostu hata mesajı gönderir (ADR-016).
 * Ham hata metni asla gönderilmez; gönderim hatası yakalanır ve loglanır.
 *
 * @param {{
 *   sendMessage: (text: string) => Promise<unknown> | unknown,
 *   logger?: { info: Function, warn: Function, error: Function }
 * }} options
 */
export function createNotifier({ sendMessage, logger = log }) {
  /**
   * @param {import('./errors.js').ClassifiedError} classified
   * @returns {Promise<boolean>} Gönderim başarılıysa true
   */
  async function notifyError(classified) {
    const code = classified?.code ?? 'UNKNOWN';
    const text =
      typeof classified?.userMessage === 'string' && classified.userMessage.trim().length > 0
        ? classified.userMessage
        : FALLBACK_USER_MESSAGE;

    try {
      await sendMessage(text);
      return true;
    } catch (err) {
      logger.error('notifier_send_failed', { code, error: err });
      return false;
    }
  }

  return { notifyError };
}
