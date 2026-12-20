import { CATEGORY_EMOJI } from '../content/formatter.js';
import { loadSources } from '../content/rssCollector.js';
import { classifyError } from '../services/errors.js';
import { log, redactSecrets } from '../services/logger.js';
import { escapeHtml, isSafeHttpUrl } from '../services/render.js';
import { getLocalDay, getLocalTime } from '../services/time.js';
import { isGroupAdmin } from './auth.js';

const DEFAULT_TIME_ZONE = 'Europe/Istanbul';
const MAX_TELEGRAM_MESSAGE_LENGTH = 4000;
const KAYNAK_EKLE_CMD_RE = /^\/kaynak_ekle(?:@\w+)?(?:\s+|$)/i;
const KAYNAK_SIL_CMD_RE = /^\/kaynak_sil(?:@\w+)?(?:\s+|$)/i;
const CATEGORY_ORDER = ['ai', 'dev', 'gaming', 'career'];
const CATEGORY_LABELS = {
  ai: 'Yapay Zekâ',
  dev: 'Yazılım',
  gaming: 'Oyun',
  career: 'Kariyer',
};
const TRIGGER_LABELS = {
  cron: 'Zamanlanmış (cron)',
  startup: 'Açılış telafisi (startup)',
  command: 'Komut (command)',
  button: 'Buton (button)',
};
const STATUS_LABELS = {
  ok: '✅ Başarılı (ok)',
  error: '❌ Hata (error)',
  running: '⏳ Çalışıyor (running)',
  interrupted: '⚠️ Yarıda kesildi (interrupted)',
};

/**
 * Telegram `setMyCommands` API'sine kaydedilen bot komut menüsü.
 * @type {ReadonlyArray<{ command: string, description: string }>}
 */
export const BOT_COMMANDS = [
  { command: 'taslak', description: 'Yeni teknoloji haberi taslağı üret' },
  { command: 'durum', description: 'Son çalışma durumu ve günlük limit' },
  { command: 'kaynaklar', description: 'Aktif haber kaynaklarını listele' },
  { command: 'kaynak_test', description: 'Tüm RSS kaynaklarını canlı test et' },
  { command: 'kaynak_ekle', description: 'Yeni RSS kaynağı ekle (yönetici)' },
  { command: 'kaynak_sil', description: 'RSS kaynağını sil (yönetici)' },
  { command: 'yardim', description: 'Komutlar ve kategori rehberi' },
  { command: 'id', description: 'Sohbet ve kullanıcı ID bilgisini göster' },
];

/**
 * Tarih veya ISO string değerini belirtilen saat diliminde `YYYY-MM-DD HH:MM` biçimine çevirir.
 * @param {Date | string | null | undefined} value
 * @param {string} timeZone
 * @returns {string}
 */
function formatLocalDateTime(value, timeZone) {
  if (!value) return '-';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return `${getLocalDay(date, timeZone)} ${getLocalTime(date, timeZone)}`;
}

/**
 * `/durum` çıktısında ham gizli bilgilerin sızmasını önler ve hata metnini tek satıra kısaltır.
 * @param {unknown} errorText
 * @param {number} [maxLength=160]
 * @returns {string}
 */
function sanitizeShortError(errorText, maxLength = 160) {
  if (!errorText) return '';
  const cleaned = redactSecrets(String(errorText)).replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, maxLength - 1).trimEnd()}…`;
}

/**
 * Telegram komut işleyicilerini (`/id`, `/taslak`, `/durum`, `/kaynaklar`, `/kaynak_ekle`, `/kaynak_sil`, `/kaynak_test`, `/yardim`) oluşturur.
 * Sohbet yetki kontrolü `createAuthMiddleware` tarafından tek merkezde yapılır; yönetici komutları `checkAdmin` kullanır.
 *
 * @param {{
 *   config?: { telegramChatId?: string, telegramAdminIds?: string[], timezone?: string, dailyManualLimit?: number },
 *   draftService?: ReturnType<typeof import('../services/draftService.js').createDraftService>,
 *   telegramChannel?: ReturnType<typeof import('../channels/telegramChannel.js').createTelegramChannel>,
 *   storage?: import('../services/botStorage.js').BotStorage,
 *   scheduler?: { getNextRun: () => Date | null } | null,
 *   sourcesService?: ReturnType<typeof import('../services/sourcesService.js').createSourcesService>,
 *   checkAdmin?: typeof isGroupAdmin,
 *   loadSourcesFn?: typeof loadSources,
 *   timezone?: string,
 *   clock?: () => Date,
 *   logger?: { info: Function, warn: Function, error: Function }
 * }} deps
 */
export function createCommandHandlers({
  config,
  draftService,
  telegramChannel,
  storage,
  scheduler,
  sourcesService,
  checkAdmin = isGroupAdmin,
  loadSourcesFn = loadSources,
  timezone,
  clock = () => new Date(),
  logger = log,
}) {
  const effectiveTimezone = timezone || config?.timezone || DEFAULT_TIME_ZONE;
  let testingSources = false;

  /**
   * Yer tutucu mesaj gönderir (`telegramChannel.sendRaw` varsa onu, yoksa `ctx.reply` kullanır).
   * @param {import('grammy').Context} ctx
   * @param {string} text
   */
  async function sendPlaceholder(ctx, text) {
    if (telegramChannel?.sendRaw) {
      return telegramChannel.sendRaw(text);
    }
    return ctx.reply(text, { link_preview_options: { is_disabled: true } });
  }

  /**
   * Yer tutucu mesajı HTML ile günceller; düzenleme arayüzü yoksa yanıt gönderir.
   * @param {import('grammy').Context} ctx
   * @param {any} placeholder
   * @param {string} html
   */
  async function updatePlaceholderHtml(ctx, placeholder, html) {
    const targetChatId = String(
      placeholder?.chat?.id ?? ctx.chat?.id ?? config?.telegramChatId ?? '',
    );
    const messageId = placeholder?.message_id;
    if (telegramChannel?.editMessage && targetChatId && messageId !== undefined) {
      await telegramChannel.editMessage(targetChatId, messageId, html);
      return;
    }
    if (ctx.api?.editMessageText && targetChatId && messageId !== undefined) {
      await ctx.api.editMessageText(targetChatId, messageId, html, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      });
      return;
    }
    await ctx.reply(html, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    });
  }
  /**
   * Sohbet ID'sini HTML biçiminde yanıtlar.
   * @param {import('grammy').Context} ctx
   */
  async function handleId(ctx) {
    const chatId = ctx.chat?.id ?? '';
    const lines = [`Bu sohbetin ID'si: <code>${escapeHtml(chatId)}</code>`];
    if (ctx.from?.id !== undefined) {
      lines.push(`Kullanıcı ID'si: <code>${escapeHtml(ctx.from.id)}</code>`);
    }
    await ctx.reply(lines.join('\n'), {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    });
  }

  /**
   * Yer tutucu mesaj gönderir, `draftService` ile taslak üretir ve aynı mesajı taslağa veya hata metnine dönüştürür.
   * @param {import('grammy').Context} ctx
   */
  async function handleTaslak(ctx) {
    if (!draftService || !telegramChannel) {
      logger.error('taslak_handler_unconfigured', {});
      return;
    }

    let placeholder;
    try {
      placeholder = await telegramChannel.sendRaw('⏳ Taslak hazırlanıyor…');
    } catch (err) {
      logger.error('taslak_placeholder_failed', { error: err });
      return;
    }

    const placeholderChatId = String(placeholder.chat?.id ?? ctx.chat?.id ?? config?.telegramChatId ?? '');
    const placeholderMessageId = placeholder.message_id;

    const onSlow = async () => {
      try {
        await telegramChannel.editMessage(
          placeholderChatId,
          placeholderMessageId,
          '⏳ Hâlâ hazırlanıyor…',
        );
      } catch (err) {
        logger.warn('taslak_slow_edit_failed', {
          chatId: placeholderChatId,
          messageId: placeholderMessageId,
          error: err,
        });
      }
    };

    let result;
    try {
      result = await draftService.run({ trigger: 'command', onSlow });
    } catch (err) {
      const classified = /** @type {any} */ (err)?.classified ?? classifyError(err);
      logger.error('taslak_command_failed', { code: classified.code, error: err });
      try {
        await telegramChannel.editMessage(
          placeholderChatId,
          placeholderMessageId,
          escapeHtml(classified.userMessage),
          { replyMarkup: { inline_keyboard: [] } },
        );
      } catch (editErr) {
        logger.error('taslak_error_edit_failed', {
          chatId: placeholderChatId,
          messageId: placeholderMessageId,
          error: editErr,
        });
      }
      return;
    }

    try {
      await telegramChannel.replaceWithDraft(
        result.key,
        result.draft,
        placeholderChatId,
        placeholderMessageId,
      );
    } catch (err) {
      logger.error('taslak_replace_failed', {
        key: result.key,
        chatId: placeholderChatId,
        messageId: placeholderMessageId,
        error: err,
      });
      try {
        await telegramChannel.send(result.draft, { key: result.key });
      } catch (sendErr) {
        logger.error('taslak_fallback_send_failed', {
          key: result.key,
          error: sendErr,
        });
        try {
          await telegramChannel.editMessage(
            placeholderChatId,
            placeholderMessageId,
            '⚠️ Taslak hazırlandı ancak mesaj güncellenemedi. Ayrıntılar loglarda.',
            { replyMarkup: { inline_keyboard: [] } },
          );
        } catch (editErr) {
          logger.error('taslak_fallback_edit_failed', {
            key: result.key,
            chatId: placeholderChatId,
            messageId: placeholderMessageId,
            error: editErr,
          });
        }
      }
    }
  }

  /**
   * Son çalışma kaydını ve bir sonraki planlı çalışma saatini okunur Türkçe HTML olarak yanıtlar.
   * @param {import('grammy').Context} ctx
   */
  async function handleDurum(ctx) {
    if (!storage) {
      logger.error('durum_handler_unconfigured', {});
      return;
    }

    const last = storage.lastRun();
    const nextRun = scheduler?.getNextRun?.() ?? null;
    const nextRunText = nextRun ? formatLocalDateTime(nextRun, effectiveTimezone) : 'Planlanmadı';
    const now = clock();
    const currentTimeText = formatLocalDateTime(now, effectiveTimezone);
    const manualUsageText =
      config?.dailyManualLimit > 0 && typeof storage.countManualRunsForDay === 'function'
        ? `Bugünkü manuel kullanım: ${storage.countManualRunsForDay(
            getLocalDay(now, effectiveTimezone),
            effectiveTimezone,
          )} / ${config.dailyManualLimit}`
        : null;

    if (!last) {
      const lines = [
        'ℹ️ Henüz bir çalışma kaydı yok.',
        `<b>Sonraki planlı çalışma:</b> ${escapeHtml(nextRunText)}`,
      ];
      if (manualUsageText) {
        lines.push(escapeHtml(manualUsageText));
      }
      lines.push(`<i>Yerel saat (${escapeHtml(effectiveTimezone)}): ${escapeHtml(currentTimeText)}</i>`);
      await ctx.reply(lines.join('\n'), {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      });
      return;
    }

    const startedText = formatLocalDateTime(last.started_at, effectiveTimezone);
    const triggerLabel = TRIGGER_LABELS[last.trigger] ?? last.trigger;
    const statusLabel = STATUS_LABELS[last.status] ?? last.status;
    const sourceText = last.source ?? '-';
    const tokensText =
      last.total_tokens !== null && last.total_tokens !== undefined ? String(last.total_tokens) : '-';

    const lines = [
      '📊 <b>Bot Durumu</b>',
      `• <b>Son çalışma:</b> ${escapeHtml(startedText)}`,
      `• <b>Tetikleyici:</b> ${escapeHtml(triggerLabel)}`,
      `• <b>Deneme:</b> ${escapeHtml(last.attempt ?? 1)}`,
      `• <b>Sonuç:</b> ${escapeHtml(statusLabel)}`,
      `• <b>Kaynak:</b> ${escapeHtml(sourceText)}`,
      `• <b>Toplam token:</b> ${escapeHtml(tokensText)}`,
    ];

    if (last.error_code) {
      lines.push(`• <b>Son hata kodu:</b> <code>${escapeHtml(last.error_code)}</code>`);
    }
    const shortError = sanitizeShortError(last.error);
    if (shortError) {
      lines.push(`• <b>Son hata:</b> ${escapeHtml(shortError)}`);
    }

    if (manualUsageText) {
      lines.push(`• ${escapeHtml(manualUsageText)}`);
    }
    lines.push(`• <b>Sonraki planlı çalışma:</b> ${escapeHtml(nextRunText)}`);
    lines.push(`<i>Yerel saat (${escapeHtml(effectiveTimezone)}): ${escapeHtml(currentTimeText)}</i>`);

    await ctx.reply(lines.join('\n'), {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    });
  }

  /**
   * RSS kaynaklarını kategoriye göre gruplanmış güvenli HTML listesi olarak yanıtlar.
   * @param {import('grammy').Context} ctx
   */
  async function handleKaynaklar(ctx) {
    let sources;
    try {
      sources = sourcesService ? await sourcesService.list() : await loadSourcesFn();
    } catch (err) {
      logger.error('kaynaklar_command_failed', { error: err });
      await ctx.reply('⚠️ Kaynak listesi şu an okunamadı. Ayrıntılar loglarda.', {
        link_preview_options: { is_disabled: true },
      });
      return;
    }

    if (!Array.isArray(sources) || sources.length === 0) {
      await ctx.reply('ℹ️ Tanımlı haber kaynağı bulunamadı.', {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      });
      return;
    }

    /** @type {Map<string, typeof sources>} */
    const grouped = new Map();
    for (const source of sources) {
      const category = source.category || 'other';
      const list = grouped.get(category) ?? [];
      list.push(source);
      grouped.set(category, list);
    }

    const orderedCategories = [
      ...CATEGORY_ORDER.filter((cat) => grouped.has(cat)),
      ...[...grouped.keys()].filter((cat) => !CATEGORY_ORDER.includes(cat)),
    ];

    const sections = [`📰 <b>Aktif Haber Kaynakları (${sources.length})</b>`];
    for (const category of orderedCategories) {
      const items = grouped.get(category) ?? [];
      const emoji = CATEGORY_EMOJI[category] ?? '•';
      const label = CATEGORY_LABELS[category] ?? category;
      sections.push('');
      sections.push(`${emoji} <b>${escapeHtml(label)} (${escapeHtml(category)})</b>`);
      for (const item of items) {
        const nameHtml = escapeHtml(item.name);
        sections.push(
          isSafeHttpUrl(item.url)
            ? `• <a href="${escapeHtml(item.url)}">${nameHtml}</a>`
            : `• ${nameHtml}`,
        );
      }
    }

    /** @type {string[]} */
    const chunks = [];
    let current = '';
    for (const line of sections) {
      const next = current ? `${current}\n${line}` : line;
      if (next.length > MAX_TELEGRAM_MESSAGE_LENGTH && current) {
        chunks.push(current);
        current = line;
      } else {
        current = next;
      }
    }
    if (current) {
      chunks.push(current);
    }

    for (const chunk of chunks) {
      await ctx.reply(chunk, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      });
    }
  }

  /**
   * Yeni RSS kaynağını doğrular ve ekler (yalnızca grup yöneticileri veya `TELEGRAM_ADMIN_IDS`).
   * @param {import('grammy').Context} ctx
   */
  async function handleKaynakEkle(ctx) {
    if (!(await checkAdmin(ctx, config, logger))) {
      await ctx.reply('⛔ Bu komut yalnızca grup yöneticilerine açıktır.', {
        link_preview_options: { is_disabled: true },
      });
      return;
    }
    if (!sourcesService) {
      logger.error('kaynak_ekle_unconfigured', {});
      return;
    }

    const rawText = typeof ctx.message?.text === 'string' ? ctx.message.text : '';
    const argsText = rawText.replace(KAYNAK_EKLE_CMD_RE, '').trim();
    const match = argsText.match(/^(\S+)\s+(\S+)\s+([\s\S]+)$/);
    if (!match) {
      await ctx.reply(
        [
          'Kullanım: <code>/kaynak_ekle &lt;kategori&gt; &lt;url&gt; &lt;Kaynak Adı&gt;</code>',
          'Örnek: <code>/kaynak_ekle dev https://example.com/rss.xml Örnek Blog</code>',
          'Kategoriler: <code>ai</code> (Yapay Zekâ), <code>dev</code> (Yazılım), <code>gaming</code> (Oyun), <code>career</code> (Kariyer) — Türkçe adlar da (ör. <code>yazılım</code>, <code>oyun</code>, <code>kariyer</code>) kabul edilir.',
        ].join('\n'),
        {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
        },
      );
      return;
    }

    const category = match[1];
    const url = match[2];
    const name = match[3].trim();

    let placeholder;
    try {
      placeholder = await sendPlaceholder(ctx, '⏳ Kaynak doğrulanıyor…');
    } catch (err) {
      logger.error('kaynak_ekle_placeholder_failed', { error: err });
      return;
    }

    let result;
    try {
      result = await sourcesService.add({ category, url, name });
    } catch (err) {
      logger.warn('kaynak_ekle_failed', { category, url, name, error: err });
      const message = sanitizeShortError(err instanceof Error ? err.message : String(err), 240);
      try {
        await updatePlaceholderHtml(
          ctx,
          placeholder,
          `⚠️ ${escapeHtml(message || 'Kaynak eklenemedi.')}`,
        );
      } catch (editErr) {
        logger.error('kaynak_ekle_error_edit_failed', { error: editErr });
      }
      return;
    }

    const successHtml = `✅ Kaynak eklendi: <b>${escapeHtml(result.source.name)}</b> (${escapeHtml(result.source.category)}, ${result.itemCount} haber bulundu, toplam ${result.total} kaynak)`;
    try {
      await updatePlaceholderHtml(ctx, placeholder, successHtml);
    } catch (err) {
      logger.error('kaynak_ekle_edit_failed', { error: err });
    }
  }

  /**
   * RSS kaynağını ad veya URL ile siler (yalnızca grup yöneticileri veya `TELEGRAM_ADMIN_IDS`).
   * @param {import('grammy').Context} ctx
   */
  async function handleKaynakSil(ctx) {
    if (!(await checkAdmin(ctx, config, logger))) {
      await ctx.reply('⛔ Bu komut yalnızca grup yöneticilerine açıktır.', {
        link_preview_options: { is_disabled: true },
      });
      return;
    }
    if (!sourcesService) {
      logger.error('kaynak_sil_unconfigured', {});
      return;
    }

    const rawText = typeof ctx.message?.text === 'string' ? ctx.message.text : '';
    const identifier = rawText.replace(KAYNAK_SIL_CMD_RE, '').trim();
    if (!identifier) {
      await ctx.reply('Kullanım: <code>/kaynak_sil &lt;Kaynak Adı veya URL&gt;</code>', {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      });
      return;
    }

    let result;
    try {
      result = await sourcesService.remove(identifier);
    } catch (err) {
      logger.warn('kaynak_sil_failed', { identifier, error: err });
      const message = sanitizeShortError(err instanceof Error ? err.message : String(err), 240);
      await ctx.reply(`⚠️ ${escapeHtml(message || 'Kaynak silinemedi.')}`, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      });
      return;
    }

    await ctx.reply(
      `🗑️ Kaynak silindi: <b>${escapeHtml(result.removed.name)}</b> (kalan ${result.total} kaynak)`,
      {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      },
    );
  }

  /**
   * Tüm aktif RSS kaynaklarını canlı test eder; gruptaki herkes çalıştırabilir, eşzamanlı kilitlidir.
   * @param {import('grammy').Context} ctx
   */
  async function handleKaynakTest(ctx) {
    if (!sourcesService) {
      logger.error('kaynak_test_unconfigured', {});
      return;
    }
    if (testingSources) {
      await ctx.reply('⏳ Kaynak testi zaten devam ediyor, lütfen bekleyin.', {
        link_preview_options: { is_disabled: true },
      });
      return;
    }

    testingSources = true;
    try {
      let placeholder;
      try {
        placeholder = await sendPlaceholder(ctx, '⏳ Kaynaklar test ediliyor…');
      } catch (err) {
        logger.error('kaynak_test_placeholder_failed', { error: err });
        return;
      }

      let testResult;
      try {
        testResult = await sourcesService.testAll();
      } catch (err) {
        logger.error('kaynak_test_failed', { error: err });
        try {
          await updatePlaceholderHtml(
            ctx,
            placeholder,
            '⚠️ Kaynak testi çalıştırılamadı. Ayrıntılar loglarda.',
          );
        } catch (editErr) {
          logger.error('kaynak_test_error_edit_failed', { error: editErr });
        }
        return;
      }

      const stats = Array.isArray(testResult?.sourceStats) ? testResult.sourceStats : [];
      if (stats.length === 0) {
        await updatePlaceholderHtml(ctx, placeholder, 'ℹ️ Test edilecek haber kaynağı bulunamadı.');
        return;
      }

      const okStats = stats.filter((s) => s.ok);
      const failStats = stats.filter((s) => !s.ok);
      const header = `✅ <b>${okStats.length}/${stats.length} kaynak çalışıyor</b>`;
      const bodyLines = [
        ...failStats.map(
          (s) =>
            `❌ <b>${escapeHtml(s.name)}</b>: ${escapeHtml(sanitizeShortError(s.error, 100) || 'Hata')}`,
        ),
        ...okStats.map((s) => `✅ ${escapeHtml(s.name)} (${s.count} haber)`),
      ];

      const outputLines = [header, ''];
      let currentLength = outputLines.join('\n').length;
      let omitted = 0;

      for (let i = 0; i < bodyLines.length; i += 1) {
        const line = bodyLines[i];
        const remainingAfter = bodyLines.length - (i + 1);
        const reserve = remainingAfter > 0 ? 40 : 0;
        if (currentLength + 1 + line.length + reserve > MAX_TELEGRAM_MESSAGE_LENGTH) {
          omitted = bodyLines.length - i;
          break;
        }
        outputLines.push(line);
        currentLength += 1 + line.length;
      }

      if (omitted > 0) {
        outputLines.push(`<i>… ve ${omitted} kaynak daha</i>`);
      }

      try {
        await updatePlaceholderHtml(ctx, placeholder, outputLines.join('\n'));
      } catch (err) {
        logger.error('kaynak_test_edit_failed', { error: err });
      }
    } finally {
      testingSources = false;
    }
  }

  /**
   * Komutlar ve kategori rehberini kısa Türkçe HTML olarak yanıtlar (`/yardim`, `/help`).
   * @param {import('grammy').Context} ctx
   */
  async function handleYardim(ctx) {
    const lines = [
      '🧭 <b>GDG Haber Botu Yardım</b>',
      '',
      '<b>Genel komutlar</b>',
      '• /taslak — Yeni teknoloji haberi taslağı üretir',
      '• /durum — Son çalışma durumunu ve günlük limiti gösterir',
      '• /kaynaklar — Aktif haber kaynaklarını listeler',
      '• /kaynak_test — Tüm RSS kaynaklarını canlı test eder',
      '• /yardim — Komutlar ve kategori rehberi',
      '• /id — Sohbet ve kullanıcı ID bilgisini gösterir',
      '',
      '<b>Yönetici komutları</b>',
      '• <code>/kaynak_ekle &lt;kategori&gt; &lt;url&gt; &lt;Kaynak Adı&gt;</code> — Yeni RSS kaynağı ekler',
      '• <code>/kaynak_sil &lt;Kaynak Adı veya URL&gt;</code> — Kaynağı listeden siler',
      '',
      '<b>Kategoriler</b>',
      '<code>ai</code> (Yapay Zekâ), <code>dev</code> (Yazılım), <code>gaming</code> (Oyun), <code>career</code> (Kariyer) — Türkçe adlar da desteklenir.',
      '',
      '<i>Not: Bot her sabah planlı saatte taslak üretir; hiçbir platforma kendi başına paylaşım yapmaz.</i>',
    ];
    await ctx.reply(lines.join('\n'), {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    });
  }

  return {
    handleId,
    handleTaslak,
    handleDurum,
    handleKaynaklar,
    handleKaynakEkle,
    handleKaynakSil,
    handleKaynakTest,
    handleYardim,
  };
}
