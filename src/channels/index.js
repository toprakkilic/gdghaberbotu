import { log } from '../services/logger.js';

/**
 * Kanal yönlendiricisi oluşturur (ADR-012).
 * `broadcast` yalnızca sabah (cron/startup) taslakları için kullanılır;
 * bir kanalın hatası diğerini engellemez.
 *
 * @param {{
 *   telegram?: { send: (draft: any, meta?: any) => Promise<any> | any } | null,
 *   email?: { send: (draft: any, meta?: any) => Promise<any> | any } | null,
 *   logger?: { info: Function, warn: Function, error: Function }
 * }} [options]
 */
export function createChannels({ telegram = null, email = null, logger = log } = {}) {
  /**
   * Etkin kanallara (Telegram ve/veya e-posta) paralel gönderim yapar.
   * @param {any} draft
   * @param {any} [meta]
   * @returns {Promise<{ telegram?: PromiseSettledResult<any>, email?: PromiseSettledResult<any> }>}
   */
  async function broadcast(draft, meta) {
    /** @type {Array<[string, { send: (draft: any, meta?: any) => any }]>} */
    const targets = [];
    if (telegram) {
      targets.push(['telegram', telegram]);
    }
    if (email) {
      targets.push(['email', email]);
    }

    const settled = await Promise.allSettled(
      targets.map(([, channel]) => Promise.resolve().then(() => channel.send(draft, meta))),
    );

    /** @type {Record<string, PromiseSettledResult<any>>} */
    const results = {};
    for (let i = 0; i < targets.length; i += 1) {
      const [name] = targets[i];
      const result = settled[i];
      results[name] = result;
      if (result.status === 'rejected') {
        logger.error('channel_send_failed', {
          channel: name,
          draftId: draft?.id ?? null,
          error: result.reason,
        });
      }
    }

    return /** @type {{ telegram?: PromiseSettledResult<any>, email?: PromiseSettledResult<any> }} */ (
      results
    );
  }

  /**
   * Taslağı yalnızca Telegram kanalına gönderir (ADR-012).
   * @param {any} draft
   * @param {any} [meta]
   */
  function telegramOnly(draft, meta) {
    if (!telegram) {
      return Promise.resolve(null);
    }
    return telegram.send(draft, meta);
  }

  return { broadcast, telegramOnly };
}
