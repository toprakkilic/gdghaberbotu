import { log, redactSecrets } from '../services/logger.js';
import { renderEmail } from '../services/render.js';

const BREVO_EMAIL_URL = 'https://api.brevo.com/v3/smtp/email';
const REQUEST_TIMEOUT_MS = 15000;
const MAX_ERROR_BODY_LENGTH = 200;

/**
 * Hata gövdesini gizli anahtarlardan temizleyip tek satırda kısaltır.
 *
 * @param {unknown} body
 * @param {string} apiKey
 * @param {number} [maxLength]
 * @returns {string}
 */
function sanitizeErrorBody(body, apiKey, maxLength = MAX_ERROR_BODY_LENGTH) {
  let text = String(body ?? '');
  if (!text.trim()) return '';
  if (apiKey) {
    text = text.replaceAll(apiKey, '[REDACTED]');
  }
  text = redactSecrets(text).replace(/\s+/g, ' ').trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

/**
 * Brevo HTTP API (`fetch`) üzerinden e-posta gönderen kanal adapter'ı oluşturur.
 * Ek paket gerektirmez; yalnızca `broadcast` yolunda (cron/startup) kullanılır (ADR-012).
 *
 * @param {{
 *   apiKey: string,
 *   from: string,
 *   to: string[],
 *   senderName?: string,
 *   fetchFn?: typeof fetch,
 *   logger?: { info: Function, warn: Function, error: Function }
 * }} options
 */
export function createEmailChannel({
  apiKey,
  from,
  to,
  senderName = 'GDG Haber Botu',
  fetchFn = fetch,
  logger = log,
}) {
  /**
   * Taslağı yapılandırılmış alıcılara Brevo SMTP API aracılığıyla gönderir.
   *
   * @param {import('../content/index.js').Draft} draft
   * @returns {Promise<string | null>} Brevo `messageId` (varsa) veya `null`
   */
  async function send(draft) {
    const { subject, text, html } = renderEmail(draft);
    const payload = {
      sender: { email: from, name: senderName },
      to: to.map((email) => ({ email })),
      subject,
      textContent: text,
      htmlContent: html,
    };

    const res = await fetchFn(BREVO_EMAIL_URL, {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!res.ok) {
      let rawBody = '';
      try {
        rawBody = await res.text();
      } catch {
        rawBody = '';
      }
      const detail = sanitizeErrorBody(rawBody, apiKey);
      const message = detail
        ? `Brevo API hatası (${res.status}): ${detail}`
        : `Brevo API hatası (${res.status})`;
      const err = new Error(message);
      /** @type {any} */ (err).status = res.status;
      logger.error('email_send_failed', {
        status: res.status,
        draftId: draft?.id ?? null,
        recipientCount: to.length,
        error: err,
      });
      throw err;
    }

    /** @type {string | null} */
    let messageId = null;
    if (typeof res.json === 'function') {
      try {
        const data = await res.json();
        if (data && typeof data === 'object' && data.messageId !== undefined && data.messageId !== null) {
          messageId = String(data.messageId);
        }
      } catch {
        // 204 gibi boş veya JSON olmayan 2xx yanıtlarında gönderim başarılı kabul edilir.
        messageId = null;
      }
    }

    logger.info('email_sent', {
      draftId: draft?.id ?? null,
      recipientCount: to.length,
      messageId,
    });
    return messageId;
  }

  return { send };
}
