import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BusyError, HardTimeoutError, RateLimitError, classifyError } from '../src/services/errors.js';

describe('classifyError', () => {
  it('spec.md §2 tablosundaki tüm hata türlerini doğru kod, mesaj ve geçicilikle eşler', () => {
    const cases = [
      {
        name: 'NO_FEEDS (büyük/küçük harf)',
        err: new Error('RSS Kaynaklarindan hic haber alinamadi (5 kaynak hatasi).'),
        expected: {
          code: 'NO_FEEDS',
          transient: true,
          userMessage: '⚠️ Haber kaynaklarına ulaşılamadı. Lütfen biraz sonra tekrar deneyin.',
        },
      },
      {
        name: 'NO_CANDIDATES',
        err: new Error('Eleme sonrasinda uygun yeni haber adayi kalmadi.'),
        expected: {
          code: 'NO_CANDIDATES',
          transient: false,
          userMessage: 'ℹ️ Son 36 saatte paylaşılmamış uygun haber kalmadı.',
        },
      },
      {
        name: 'NO_VALID_DRAFT (normal akış)',
        err: new Error('Denenen 6 adaydan gecerli taslak uretilemedi: x'),
        expected: {
          code: 'NO_VALID_DRAFT',
          transient: false,
          userMessage: '⚠️ Adayların hiçbiri doğrulamadan geçemedi. /taslak ile tekrar deneyebilirsiniz.',
        },
      },
      {
        name: 'NO_VALID_DRAFT (yeniden yazma doğrulama hatası)',
        err: new Error('Yeniden yazilan taslak dogrulamadan gecemedi: baslik cok uzun'),
        expected: {
          code: 'NO_VALID_DRAFT',
          transient: false,
          userMessage: '⚠️ Adayların hiçbiri doğrulamadan geçemedi. /taslak ile tekrar deneyebilirsiniz.',
        },
      },
      {
        name: 'CACHE_MISS',
        err: new Error('Yeniden yazilacak haber onbellekte bulunamadi (sameItemId: abc).'),
        expected: {
          code: 'CACHE_MISS',
          transient: false,
          userMessage: 'Bu haber artık önbellekte yok, "Başka haber"i deneyin.',
        },
      },
      {
        name: 'NO_API_KEY (küçük harf)',
        err: new Error('gemini_api_key ortam degiskeni tanimli degil.'),
        expected: {
          code: 'NO_API_KEY',
          transient: false,
          userMessage: '⚠️ Gemini API anahtarı tanımlı değil. Sunucudaki .env dosyasını kontrol edin.',
        },
      },
      {
        name: 'NO_API_KEY (büyük harf)',
        err: new Error('GEMINI_API_KEY ortam degiskeni tanimli degil.'),
        expected: {
          code: 'NO_API_KEY',
          transient: false,
          userMessage: '⚠️ Gemini API anahtarı tanımlı değil. Sunucudaki .env dosyasını kontrol edin.',
        },
      },
      {
        name: 'QUOTA (ApiError status: 429)',
        err: Object.assign(new Error('Too Many Requests'), { status: 429 }),
        expected: {
          code: 'QUOTA',
          transient: true,
          userMessage: '⚠️ Gemini kotası doldu.',
        },
      },
      {
        name: 'QUOTA (RESOURCE_EXHAUSTED)',
        err: new Error('got status: RESOURCE_EXHAUSTED'),
        expected: {
          code: 'QUOTA',
          transient: true,
          userMessage: '⚠️ Gemini kotası doldu.',
        },
      },
      {
        name: 'QUOTA (mesajda HTTP 429)',
        err: new Error('HTTP 429 returned from upstream'),
        expected: {
          code: 'QUOTA',
          transient: true,
          userMessage: '⚠️ Gemini kotası doldu.',
        },
      },
      {
        name: 'QUOTA (mesajda status: 429)',
        err: new Error('Upstream failed with status: 429'),
        expected: {
          code: 'QUOTA',
          transient: true,
          userMessage: '⚠️ Gemini kotası doldu.',
        },
      },
      {
        name: 'UNKNOWN (yanlış pozitif 429 — article 14290)',
        err: new Error('article 14290 parse failed'),
        expected: {
          code: 'UNKNOWN',
          transient: false,
          userMessage: '⚠️ Taslak üretilemedi. Ayrıntılar loglarda.',
        },
      },
      {
        name: 'UNKNOWN (yanlış pozitif 429 — line 429)',
        err: new Error('syntax error at line 429'),
        expected: {
          code: 'UNKNOWN',
          transient: false,
          userMessage: '⚠️ Taslak üretilemedi. Ayrıntılar loglarda.',
        },
      },
      {
        name: 'NETWORK (status: 503)',
        err: Object.assign(new Error('Service Unavailable'), { status: 503 }),
        expected: {
          code: 'NETWORK',
          transient: true,
          userMessage: '⚠️ Geçici bir bağlantı sorunu oluştu.',
        },
      },
      {
        name: 'NETWORK (cause.code: ECONNRESET)',
        err: Object.assign(new TypeError('Request error'), { cause: { code: 'ECONNRESET' } }),
        expected: {
          code: 'NETWORK',
          transient: true,
          userMessage: '⚠️ Geçici bir bağlantı sorunu oluştu.',
        },
      },
      {
        name: 'NETWORK (code: ETIMEDOUT)',
        err: Object.assign(new Error('socket timeout'), { code: 'ETIMEDOUT' }),
        expected: {
          code: 'NETWORK',
          transient: true,
          userMessage: '⚠️ Geçici bir bağlantı sorunu oluştu.',
        },
      },
      {
        name: 'NETWORK (fetch failed)',
        err: new TypeError('fetch failed'),
        expected: {
          code: 'NETWORK',
          transient: true,
          userMessage: '⚠️ Geçici bir bağlantı sorunu oluştu.',
        },
      },
      {
        name: 'BUSY (BusyError)',
        err: new BusyError(),
        expected: {
          code: 'BUSY',
          transient: true,
          userMessage: 'Şu an başka bir taslak hazırlanıyor, birazdan tekrar deneyin.',
        },
      },
      {
        name: 'TIMEOUT (HardTimeoutError)',
        err: new HardTimeoutError(),
        expected: {
          code: 'TIMEOUT',
          transient: false,
          userMessage: '⚠️ Taslak 3 dakikada hazırlanamadı. Hazır olursa ayrıca gönderilecek.',
        },
      },
      {
        name: 'RATE_LIMITED (cooldown)',
        err: new RateLimitError('cooldown', { reason: 'cooldown', retryAfterSec: 12 }),
        expected: {
          code: 'RATE_LIMITED',
          transient: false,
          userMessage: '⏳ Çok sık istek yapıldı. Lütfen 12 saniye sonra tekrar deneyin.',
        },
      },
      {
        name: 'RATE_LIMITED (cooldown en az 1 saniye)',
        err: new RateLimitError('cooldown', { reason: 'cooldown', retryAfterSec: 0 }),
        expected: {
          code: 'RATE_LIMITED',
          transient: false,
          userMessage: '⏳ Çok sık istek yapıldı. Lütfen 1 saniye sonra tekrar deneyin.',
        },
      },
      {
        name: 'RATE_LIMITED (daily_limit)',
        err: new RateLimitError('limit', { reason: 'daily_limit', limit: 15 }),
        expected: {
          code: 'RATE_LIMITED',
          transient: false,
          userMessage: "⚠️ Bugünkü manuel taslak limitine (15/15) ulaşıldı. Yarın veya sabah 09:00'da tekrar deneyebilirsiniz.",
        },
      },
      {
        name: 'UNKNOWN (bilinmeyen hata)',
        err: new Error('Beklenmeyen dahili hata'),
        expected: {
          code: 'UNKNOWN',
          transient: false,
          userMessage: '⚠️ Taslak üretilemedi. Ayrıntılar loglarda.',
        },
      },
      {
        name: 'UNKNOWN (null)',
        err: null,
        expected: {
          code: 'UNKNOWN',
          transient: false,
          userMessage: '⚠️ Taslak üretilemedi. Ayrıntılar loglarda.',
        },
      },
    ];

    for (const tc of cases) {
      assert.deepEqual(classifyError(tc.err), tc.expected, tc.name);
    }
  });

  it('BusyError, HardTimeoutError ve RateLimitError instanceof ile tanınır', () => {
    const busy = new BusyError();
    const timeout = new HardTimeoutError();
    const rate = new RateLimitError('cooldown', { reason: 'cooldown', retryAfterSec: 10, limit: 15 });
    assert.equal(busy instanceof Error, true);
    assert.equal(busy instanceof BusyError, true);
    assert.equal(busy.name, 'BusyError');
    assert.equal(timeout instanceof Error, true);
    assert.equal(timeout instanceof HardTimeoutError, true);
    assert.equal(timeout.name, 'HardTimeoutError');
    assert.equal(rate instanceof Error, true);
    assert.equal(rate instanceof RateLimitError, true);
    assert.equal(rate.name, 'RateLimitError');
    assert.equal(rate.reason, 'cooldown');
    assert.equal(rate.retryAfterSec, 10);
    assert.equal(rate.limit, 15);
  });
});
