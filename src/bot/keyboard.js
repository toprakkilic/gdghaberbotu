import { InlineKeyboard } from 'grammy';
import { buildWhatsAppLink } from '../services/render.js';

/**
 * Taslak mesajının altına eklenecek 3 satırlık inline klavyeyi üretir (docs/architecture.md §4, ADR-003).
 *
 * @param {number | string} key `drafts.key` kısa sayısal anahtarı
 * @param {import('../content/index.js').Draft} draft
 * @returns {InlineKeyboard}
 */
export function buildDraftKeyboard(key, draft) {
  return new InlineKeyboard()
    .url("📲 WhatsApp'ta paylaş", buildWhatsAppLink(draft.text))
    .row()
    .text('✍️ Yeniden yaz', `rw:${key}`)
    .text('🔄 Başka haber', `nx:${key}`)
    .row()
    .text('✅ Paylaşıldı', `ok:${key}`);
}
