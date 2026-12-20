# Spec — Dağıtım ve Altyapı (Kişi B)

Kaynak: "Proje belgesi: Haber Botu" (11 Ara 2026). Bu dosya o belgenin Kişi B'yi ilgilendiren kısmını ve Kişi A'nın **gerçekte yazdığı** koda göre güncellenmiş sözleşmeyi içerir.

## 1. Kapsam

Kişi B şunlardan sorumludur:

1. Kanal adaptörü arayüzü `send(draft)` ve iki adaptör: Telegram, e-posta.
2. grammY botu: önizleme, kopyalanabilir ham metin, butonlar, callback'ler, yetki kontrolü, komutlar.
3. `api.whatsapp.com/send` paylaşım linki (URL-encode edilmiş; emoji ve satır sonları bozulmadan, ADR-018).
4. `node-cron` zamanlaması (09:00, Europe/Istanbul). Hata olursa Telegram'a hata mesajı.
5. Config ve `.env` okuma, `.env.example` güncellemesi.
6. `Dockerfile`, `compose.yaml` (SQLite kalıcı volume'da), sunucuya kurulum.
7. Loglama (ne zaman çalıştı, hangi haber seçildi, kaç token harcandı) ve `README.md`.

Kapsam dışı: haber seçimi, LLM istemleri, doğrulama, içerik hattı seed dosyası (`src/content/`, `data/sources.json`). Çalışma anındaki kaynak listesi `storage/sources.json` üzerinde B'nin `sourcesService` servisiyle yönetilir (ADR-020).

## 2. Kişi A ile sözleşme (gerçek koddan)

Giriş noktası: `src/content/index.js`

```js
import { generateDraft, markDraftAsSent } from './content/index.js';
import { CATEGORY_EMOJI } from './content/formatter.js';
```

### `Draft` tipi

| Alan | Tip | Not |
|---|---|---|
| `id` | `string` | Normalize edilmiş URL'nin **SHA-256 hex** değeri, **64 karakter** |
| `category` | `'ai'\|'dev'\|'gaming'\|'career'` | |
| `title` | `string` | Emoji ve yıldız içermez |
| `summary` | `string` | 1–2 cümle, yalnızca kaynak metne dayanır |
| `question` | `string` | `?` ile biter |
| `url` | `string` | Gerçek kaynak linki (LLM değil, kod ekler) |
| `source` | `string` | `sources.json` içindeki `name` |
| `text` | `string` | **Biçimlendirilmiş nihai mesaj** (≤ 600 karakter, WhatsApp biçimi: `*kalın*`). Makale metni **değildir**. |

`draft.text` biçimi:

```
🤖 *Başlık*
Özet cümlesi.
🔗 Detaylı bilgi için: https://…
💬 Soru?
```

### `generateDraft(options) → Promise<Draft>`

| Seçenek | Ne işe yarar | B nerede kullanır |
|---|---|---|
| (yok) | Normal akış: topla → ele → seç → yaz → doğrula | cron, `/taslak` |
| `excludeIds: string[]` | Bu id'leri aday listesinden çıkarır | "Başka haber" |
| `sameItemId: string` | Önbellekteki aynı haberi farklı üslupla yeniden yazar | "Yeniden yaz" |
| `onMetrics: (m) => void` | Token kullanımı, seçim gerekçesi, deneme sayısı vb. | Loglama, `runs` tablosu |
| `recordAsSeen` (varsayılan `true`) | Üretilen haberi `seen_items` tablosuna yazar | Varsayılan bırakılır |
| `dbPath`, `storage` | Veritabanı yolu ya da enjekte edilmiş storage | `DB_PATH` env yeterli |
| `sourcesPath` | Çalışma RSS kaynak dosyası (`storage/sources.json`) | `draftService` üzerinden `config.sourcesPath` iletilir (ADR-020) |

`onMetrics` nesnesi (normal akış): `{ mode: 'generate', selectedId, source, selectionReason, rssErrorCount, filterStats, candidateRank, attempts, usage: { promptTokens, outputTokens, totalTokens } }`. Yeniden yazmada: `{ mode: 'rewrite', selectedId, source, attempts, usage }`.

### `markDraftAsSent(draft)`

`seen_items.sent_at` değerini şimdiki zamana çeker. "Paylaşıldı" butonunda çağrılabilir. Zorunlu değildir, çünkü üretim anında zaten kayıt yapılıyor (aşağıya bakın).

### B'nin bilmesi gereken davranışlar

1. **Haber, üretildiği anda "gönderildi" sayılır.** `recordAsSeen` varsayılan olarak `true`. Beğenilmeyip "Başka haber" ile geçilen taslak da 14 gün boyunca tekrar gelmez ve kategori rotasyonunu etkiler. Bu Kişi A'nın kararıdır ve kabul edilmiştir (ADR-008).
2. **Hata türleri:** `generateDraft` başarısızlıkta `Error` fırlatır, `null` dönmez. `classifyError` (ADR-016) bunları şöyle eşler:

| Eşleşme (mesaj / durum) | Kod | Geçici mi | Gruba giden mesaj |
|---|---|---|---|
| `RSS kaynaklarindan hic haber alinamadi` | `NO_FEEDS` | evet | ⚠️ Haber kaynaklarına ulaşılamadı. Biraz sonra tekrar denenecek. |
| `uygun yeni haber adayi kalmadi` | `NO_CANDIDATES` | hayır | ℹ️ Son 36 saatte paylaşılmamış uygun haber kalmadı. |
| `adaydan gecerli taslak uretilemedi` / `dogrulamadan gecemedi` | `NO_VALID_DRAFT` | hayır | ⚠️ Adayların hiçbiri doğrulamadan geçemedi. /taslak ile tekrar deneyebilirsiniz. |
| `onbellekte bulunamadi` | `CACHE_MISS` | hayır | Bu haber artık önbellekte yok, "Başka haber"i deneyin. |
| `GEMINI_API_KEY` | `NO_API_KEY` | hayır | ⚠️ Gemini API anahtarı tanımlı değil. Sunucudaki .env dosyasını kontrol edin. |
| HTTP 429 / `RESOURCE_EXHAUSTED` | `QUOTA` | evet | ⚠️ Gemini kotası doldu. |
| HTTP 5xx, `fetch failed`, `ETIMEDOUT`, `ECONNRESET` | `NETWORK` | evet | ⚠️ Geçici bir bağlantı sorunu oluştu. |
| `BusyError` | `BUSY` | evet | Şu an başka bir taslak hazırlanıyor, birazdan tekrar deneyin. |
| `HardTimeoutError` | `TIMEOUT` | hayır | ⚠️ Taslak 3 dakikada hazırlanamadı. Hazır olursa ayrıca gönderilecek. |
| `RateLimitError` | `RATE_LIMITED` | hayır | Cooldown: `⏳ Çok sık istek yapıldı. Lütfen X saniye sonra tekrar deneyin.` · Günlük limit: `⚠️ Bugünkü manuel taslak limitine (N/N) ulaşıldı. Yarın veya sabah 09:00'da tekrar deneyebilirsiniz.` |
| diğer | `UNKNOWN` | hayır | ⚠️ Taslak üretilemedi. Ayrıntılar loglarda. |

Eşleşme, hem mesajın hem de desenlerin küçük harfe çevrilmiş halinde alt dize araması ile yapılır; `QUOTA`/`NETWORK` için `err.status` (429, 500–599) ve `err.cause?.code` de kontrol edilir. A mesajlarını değiştirirse bu tablo ve `errors.test.js` güncellenir.
3. **Süre:** Bir çağrı en kötü durumda 6 aday × (sayfa indirme 12 sn zaman aşımı + 2 LLM çağrısı) yapabilir. Kabul kriterindeki 60 saniyeyi aşabilir. Çağrı iptal edilemez. B tarafı 45 sn'de ara durum gösterir, 3 dk sert sınır koyar ve geç gelen sonucu yine teslim eder (ADR-011).
4. **Veritabanı:** A'nın kodu her çağrıda kendi SQLite bağlantısını açıp kapatır. Dosya yolu `DB_PATH` env değişkeninden okunur (varsayılan `./data/haber-botu.sqlite`). WAL modu açık.
5. **Eşzamanlılık:** İki `generateDraft` çağrısı aynı anda çalışırsa aynı haberi seçebilir. Eşzamanlı çağrıyı önlemek B'nin işi (ADR-006).

## 3. Fonksiyonel gereksinimler

### Telegram

- Taslak gruba **tek mesaj** olarak gider (ADR-002). Mesajda okunur önizleme (HTML), `<pre>` içinde kopyalanacak ham metin (`draft.text`) ve butonlar bulunur.
- Butonlar:

| Buton | Tür | Davranış |
|---|---|---|
| WhatsApp'ta paylaş | URL butonu | `https://api.whatsapp.com/send?text=<encodeURIComponent(draft.text)>` (ADR-018) |
| Yeniden yaz | callback | `generateDraft({ sameItemId })` → mesaj yerinde güncellenir |
| Başka haber | callback | `generateDraft({ excludeIds })` → mesaj yerinde güncellenir |
| Paylaşıldı | callback | Mesajın altına "✅ X tarafından WhatsApp'a paylaşıldı" eklenir, butonlar kaldırılır, aynı taslak ikinci kez paylaşılamaz |

- Komutlar:
  - `/taslak` (hemen yeni taslak; manuel hız sınırlamasına tabi — ADR-019)
  - `/kaynaklar` (aktif `storage/sources.json` listesi; kategori başlıklarında etiket ve kod birlikte gösterilir)
  - `/kaynak_ekle <kategori> <url> <Kaynak Adı>` (yalnızca grup yöneticisi, anonim grup yöneticisi veya `TELEGRAM_ADMIN_IDS`; Türkçe kategori takma adları canonical `ai|dev|gaming|career` koduna normalize edilir; canlı RSS doğrulamalı — ADR-020)
  - `/kaynak_sil <Kaynak Adı veya URL>` (yalnızca grup yöneticisi, anonim grup yöneticisi veya `TELEGRAM_ADMIN_IDS`; en az 1 kaynak kalmalı — ADR-020)
  - `/kaynak_test` (tüm aktif kaynakları canlı test eder; LLM çağırmadığı için gruptaki herkese açık, eşzamanlı kilitli — ADR-020)
  - `/yardim` (`/help`) (genel/yönetici komutları ve kategori rehberi)
  - `/durum` (son çalışma zamanı, sonucu, son hata ve `dailyManualLimit > 0` iken `Bugünkü manuel kullanım: X / Y`)
  - `/id` (sohbet ID'sini gösterir; yalnızca `TELEGRAM_CHAT_ID` boşsa ya da `NODE_ENV !== 'production'` iken çalışır)
  - Açılışta `BOT_COMMANDS` listesi `bot.api.setMyCommands` ile kaydedilir; hata açılışı engellemez, uyarı olarak loglanır.
- Yetki: Komutlar ve callback'ler yalnızca `TELEGRAM_CHAT_ID` grubundan kabul edilir, başka yerden gelenler sessizce yok sayılır. Kaynak değiştirme komutları (`/kaynak_ekle`, `/kaynak_sil`) ek olarak `isGroupAdmin` kontrolünden geçer; Telegram API hatasında fail-closed (`false`) davranır.
- Hız sınırlama (ADR-019): `trigger ∈ {command, button}` için `manualCooldownMs` (varsayılan 30 sn) ve `dailyManualLimit` (varsayılan 15/gün). `cron` ve `startup` muaftır; `BUSY` ve `RATE_LIMITED` hataları sayılmaz.
- Sertleştirme: Bot gruba eklendikten sonra BotFather'da **Allow Groups** kapatılır, böylece başkaları botu kendi gruplarına ekleyemez.
- Günde bir haber: Bir taslak "Paylaşıldı" olunca aynı günün diğer bekleyen taslakları kapanır (ADR-014).

### E-posta

- `config.channels.email.enabled` ile açılıp kapanır. Açıkken **yalnızca sabah taslağı** (cron ya da açılış telafisi) `to` listesine gider. `/taslak` ve buton yenilemeleri e-postaya gitmez (ADR-012).
- Brevo kullanılırsa gönderen adres Brevo'da doğrulanmış olmalı.
- Konu satırı: `[GDG Haber] <başlık>`. Gövde: `draft.text` (düz metin) ve isteğe bağlı basit HTML.

### Zamanlama ve hata bildirimi

- `config.schedule` (varsayılan `0 9 * * *`) ve `config.timezone` (`Europe/Istanbul`).
- Çalışma sonucu `runs` tablosuna yazılır. Hata olursa gruba §2'deki tablodan gelen kullanıcı mesajı gider.
- Geçici hata ya da meşgul kilitte 2 dk sonra bir kez tekrar. Bot 09:00–12:00 arasında açılırsa ve bugünün sabah taslağı yoksa telafi eder (ADR-013).
- Çökme sonrası yarım kalan çalışmalar açılışta `interrupted` olarak işaretlenir (ADR-015).

### Loglama

- Her çalışma için tek satır yapılandırılmış log: zaman, tetikleyici (`cron|command|button`), sonuç, seçilen haber id'si ve kaynağı, toplam token.

## 4. Kabul kriterleri (B'yi ilgilendirenler)

### Telegram ve kanallar
- [ ] "WhatsApp'ta paylaş" telefonda ve Windows WhatsApp Desktop'ta mesaj hazır yazılmış halde açılıyor; emoji ve satır sonları bozulmuyor (`api.whatsapp.com/send`).
- [ ] Yeniden yaz, Başka haber ve Paylaşıldı butonları çalışıyor.
- [ ] Yetkili grubun dışından gelen buton tıklamaları ve komutlar işlem yapmıyor.
- [ ] `/taslak` 60 saniye içinde yeni bir taslak üretiyor.
- [ ] E-posta kanalı config'ten açılıp kapatılabiliyor; açıkken taslak e-postayla da geliyor.

### Dayanıklılık ve altyapı
- [ ] Deneme döneminde bot her gün 09:00'da (±5 dk) Telegram grubuna taslak gönderiyor.
- [ ] LLM hatası ya da kota aşımında bot çökmüyor; Telegram'a hata mesajı geliyor.
- [ ] Bir RSS kaynağı çalışmasa da bot taslak üretmeye devam ediyor (A'nın kodu karşılıyor; uçtan uca doğrulanacak).
- [ ] Container yeniden başladığında SQLite verisi kaybolmuyor.
- [ ] Repoda gizli bilgi yok; `.env.example` mevcut.
- [ ] README'yi okuyan bir ekip üyesi kaynak ekleyip botu kendi bilgisayarında çalıştırabiliyor.

### Süreç
- [ ] B'nin işi `feature/haber-botu-dagitim` dalında geliştirildi, localde uçtan uca denendi, sonra `main`'e merge edildi.

## 5. Açık sorular

Bkz. `docs/state.md` → "Açık sorular".
