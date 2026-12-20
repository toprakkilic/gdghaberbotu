import { CATEGORY_EMOJI } from '../content/formatter.js';

/**
 * @typedef {import('../content/index.js').Draft} Draft
 */

/**
 * HTML metin ve attribute değerlerinde özel karakterleri escape eder.
 *
 * @param {unknown} str
 * @returns {string}
 */
export function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * URL'nin güvenli bir `http:` veya `https:` adresi olup olmadığını kontrol eder.
 *
 * @param {unknown} url
 * @returns {boolean}
 */
export function isSafeHttpUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Taslağı Telegram `parse_mode: 'HTML'` formatında tek mesaj gövdesine dönüştürür (architecture.md §4).
 * Önizleme `draft` alanlarından ayrı üretilir; `<pre>` içinde ham `draft.text` (escape edilmiş) yer alır.
 *
 * @param {Draft} draft
 * @param {{
 *   sharedBy?: string,
 *   sharedAt?: string,
 *   closedNote?: boolean,
 *   lateNote?: boolean,
 *   slowNotice?: boolean
 * }} [options]
 * @returns {string}
 */
export function renderTelegramHtml(
  draft,
  { sharedBy, sharedAt, closedNote = false, lateNote = false, slowNotice = false } = {},
) {
  const emoji = CATEGORY_EMOJI[draft.category] || '💻';
  const sourceLabel = draft.source || draft.url;
  const sourceLink = isSafeHttpUrl(draft.url)
    ? `<a href="${escapeHtml(draft.url)}">${escapeHtml(sourceLabel)}</a>`
    : escapeHtml(sourceLabel);

  const prefix = lateNote ? '⏱️ <i>Geç gelen taslak:</i>\n\n' : '';
  const body = [
    `${emoji} <b>${escapeHtml(draft.title)}</b>`,
    escapeHtml(draft.summary),
    `🔗 Detaylı bilgi için: ${sourceLink}`,
    `💬 ${escapeHtml(draft.question)}`,
    '',
    '📋 <i>Kopyalanacak metin:</i>',
    `<pre>${escapeHtml(draft.text)}</pre>`,
  ].join('\n');

  let message = `${prefix}${body}`;

  if (sharedBy) {
    const atSuffix = sharedAt ? ` · ${escapeHtml(sharedAt)}` : '';
    message += `\n\n✅ <b>${escapeHtml(sharedBy)}</b> tarafından WhatsApp'a paylaşıldı${atSuffix}`;
  }
  if (closedNote) {
    message += '\n\nℹ️ Bugünün haberi paylaşıldı.';
  }
  if (slowNotice) {
    message += '\n\n⏳ Hâlâ hazırlanıyor…';
  }

  return message;
}

/**
 * Verilen taslak metninden WhatsApp paylaşım (`api.whatsapp.com/send`) bağlantısı üretir.
 * (`wa.me` yönlendirmesi bazı istemcilerde emoji karakterlerini bozabilir.)
 *
 * @param {string} text
 * @returns {string}
 */
export function buildWhatsAppLink(text) {
  return `https://api.whatsapp.com/send?text=${encodeURIComponent(String(text ?? ''))}`;
}

/**
 * Taslağı e-posta gönderimine uygun konu, düz metin ve basit HTML biçimine dönüştürür.
 *
 * @param {Draft} draft
 * @returns {{ subject: string, text: string, html: string }}
 */
export function renderEmail(draft) {
  const emoji = CATEGORY_EMOJI[draft.category] || '💻';
  const sourceLabel = draft.source || draft.url;
  const sourceLink = isSafeHttpUrl(draft.url)
    ? `<a href="${escapeHtml(draft.url)}">${escapeHtml(sourceLabel)}</a>`
    : escapeHtml(sourceLabel);
  const html = [
    `<p>${emoji} <b>${escapeHtml(draft.title)}</b></p>`,
    `<p>${escapeHtml(draft.summary)}</p>`,
    `<p>🔗 Detaylı bilgi için: ${sourceLink}</p>`,
    `<p>💬 ${escapeHtml(draft.question)}</p>`,
    '<hr>',
    `<pre style="white-space:pre-wrap;font-family:inherit">${escapeHtml(draft.text)}</pre>`,
  ].join('\n');

  return {
    subject: `[GDG Haber] ${draft.title}`,
    text: draft.text,
    html,
  };
}
