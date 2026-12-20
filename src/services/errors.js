/**
 * Aynı anda ikinci taslak üretimi istendiğinde fırlatılır (ADR-006).
 */
export class BusyError extends Error {
  /**
   * @param {string} [message]
   */
  constructor(message = 'Şu an başka bir taslak hazırlanıyor, birazdan tekrar deneyin.') {
    super(message);
    this.name = 'BusyError';
  }
}

/**
 * Taslak üretimi sert zaman sınırını (varsayılan 3 dk) aştığında fırlatılır (ADR-011).
 */
export class HardTimeoutError extends Error {
  /**
   * @param {string} [message]
   */
  constructor(message = 'Taslak 3 dakikada hazırlanamadı. Hazır olursa ayrıca gönderilecek.') {
    super(message);
    this.name = 'HardTimeoutError';
  }
}

/**
 * Manuel taslak üretiminde bekleme süresi (cooldown) veya günlük limit aşıldığında fırlatılır.
 */
export class RateLimitError extends Error {
  /**
   * @param {string} message
   * @param {{ reason?: 'cooldown'|'daily_limit', retryAfterSec?: number, limit?: number }} [options]
   */
  constructor(message, { reason = 'cooldown', retryAfterSec, limit } = {}) {
    super(message);
    this.name = 'RateLimitError';
    this.reason = reason;
    this.retryAfterSec = retryAfterSec;
    this.limit = limit;
  }
}

/**
 * @typedef {{
 *   code: 'NO_FEEDS'|'NO_CANDIDATES'|'NO_VALID_DRAFT'|'CACHE_MISS'|'NO_API_KEY'|'QUOTA'|'NETWORK'|'BUSY'|'TIMEOUT'|'RATE_LIMITED'|'UNKNOWN',
 *   userMessage: string,
 *   transient: boolean
 * }} ClassifiedError
 */

const MESSAGE_RULES = [
  {
    patterns: ['rss kaynaklarindan hic haber alinamadi'],
    code: 'NO_FEEDS',
    transient: true,
    userMessage: '⚠️ Haber kaynaklarına ulaşılamadı. Lütfen biraz sonra tekrar deneyin.',
  },
  {
    patterns: ['uygun yeni haber adayi kalmadi'],
    code: 'NO_CANDIDATES',
    transient: false,
    userMessage: 'ℹ️ Son 36 saatte paylaşılmamış uygun haber kalmadı.',
  },
  {
    patterns: ['adaydan gecerli taslak uretilemedi', 'dogrulamadan gecemedi'],
    code: 'NO_VALID_DRAFT',
    transient: false,
    userMessage: '⚠️ Adayların hiçbiri doğrulamadan geçemedi. /taslak ile tekrar deneyebilirsiniz.',
  },
  {
    patterns: ['onbellekte bulunamadi'],
    code: 'CACHE_MISS',
    transient: false,
    userMessage: 'Bu haber artık önbellekte yok, "Başka haber"i deneyin.',
  },
  {
    patterns: ['gemini_api_key'],
    code: 'NO_API_KEY',
    transient: false,
    userMessage: '⚠️ Gemini API anahtarı tanımlı değil. Sunucudaki .env dosyasını kontrol edin.',
  },
];

const NETWORK_TOKENS = ['fetch failed', 'etimedout', 'econnreset'];
const QUOTA_MESSAGE_RE =
  /resource_exhausted|too many requests|\bhttp\s*429\b|\bstatus[:=\s]+429\b|\bcode[:=\s]+429\b/i;

/**
 * Ham hatayı kullanıcı dostu Türkçe mesaja, sabit koda ve geçicilik bilgisine sınıflandırır (ADR-016, spec.md §2).
 *
 * @param {unknown} err
 * @returns {ClassifiedError}
 */
export function classifyError(err) {
  if (err instanceof BusyError) {
    return {
      code: 'BUSY',
      transient: true,
      userMessage: 'Şu an başka bir taslak hazırlanıyor, birazdan tekrar deneyin.',
    };
  }

  if (err instanceof HardTimeoutError) {
    return {
      code: 'TIMEOUT',
      transient: false,
      userMessage: '⚠️ Taslak 3 dakikada hazırlanamadı. Hazır olursa ayrıca gönderilecek.',
    };
  }

  if (err instanceof RateLimitError) {
    if (err.reason === 'daily_limit') {
      return {
        code: 'RATE_LIMITED',
        transient: false,
        userMessage: `⚠️ Bugünkü manuel taslak limitine (${err.limit}/${err.limit}) ulaşıldı. Yarın veya sabah 09:00'da tekrar deneyebilirsiniz.`,
      };
    }
    return {
      code: 'RATE_LIMITED',
      transient: false,
      userMessage: `⏳ Çok sık istek yapıldı. Lütfen ${Math.max(1, err.retryAfterSec ?? 1)} saniye sonra tekrar deneyin.`,
    };
  }

  const anyErr = /** @type {any} */ (err);
  const status = anyErr?.status;
  const message = String(anyErr?.message ?? err ?? '').toLowerCase();
  const codeText = String(anyErr?.code ?? '').toLowerCase();
  const causeCodeText = String(anyErr?.cause?.code ?? '').toLowerCase();

  for (const rule of MESSAGE_RULES) {
    if (rule.patterns.some((pattern) => message.includes(pattern))) {
      return {
        code: rule.code,
        transient: rule.transient,
        userMessage: rule.userMessage,
      };
    }
  }

  if (status === 429 || QUOTA_MESSAGE_RE.test(message)) {
    return {
      code: 'QUOTA',
      transient: true,
      userMessage: '⚠️ Gemini kotası doldu.',
    };
  }

  const isServerError = typeof status === 'number' && status >= 500 && status <= 599;
  const isNetworkText = NETWORK_TOKENS.some(
    (token) => message.includes(token) || codeText.includes(token) || causeCodeText.includes(token),
  );
  if (isServerError || isNetworkText) {
    return {
      code: 'NETWORK',
      transient: true,
      userMessage: '⚠️ Geçici bir bağlantı sorunu oluştu.',
    };
  }

  return {
    code: 'UNKNOWN',
    transient: false,
    userMessage: '⚠️ Taslak üretilemedi. Ayrıntılar loglarda.',
  };
}
