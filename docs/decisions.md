# Mimari kararlar (ADR)

Biçim: Bağlam → Karar → Gerekçe → Sonuç. Yeni karar en alta eklenir. Kararı değiştirmek için eskisini silme; yeni bir ADR yaz ve eskisinin durumunu "Yerine geçti: ADR-0XX" yap.

---

## ADR-001 — Telegram mesajlarında HTML parse mode
**Durum:** Kabul · 2026-12-18

**Bağlam:** Önizlemede başlık kalın olmalı. Telegram MarkdownV2'de `_ * [ ] ( ) ~ \` > # + - = | { } . !` karakterlerinin hepsi escape edilmeli. Haber metinleri bu karakterlerle dolu.

**Karar:** `parse_mode: 'HTML'` kullanılır. Escape edilmesi gerekenler yalnızca `& < >` (ve attribute içinde `"`).

**Gerekçe:** Escape kuralı küçük ve test edilebilir. MarkdownV2'de tek bir unutulan nokta, mesajın 400 hatasıyla hiç gitmemesine yol açar.

**Sonuç:** `render.js` içinde `escapeHtml` fonksiyonu ve bu fonksiyon için birim testi zorunlu.

---

## ADR-002 — Taslak tek bir Telegram mesajı olarak gider
**Durum:** Kabul · 2026-12-18

**Bağlam:** Proje belgesi bot'un üç şey gönderdiğini söylüyor: önizleme, kod bloğunda ham metin ve butonlar. Bunlar üç ayrı mesaj olursa "Yeniden yaz" ve "Başka haber" üç mesajı birden güncellemek zorunda kalır.

**Karar:** Önizleme ve `<pre>` bloğu aynı mesajın metninde, butonlar o mesajın inline klavyesinde. Yeniden yaz ve Başka haber **aynı mesajı** `editMessageText` ile günceller.

**Gerekçe:** Grup temiz kalır. Tek `message_id` takip edilir. Uzunluk (~1400) 4096 sınırının çok altında.

**Sonuç:** Eski taslağın içeriği `drafts` tablosunda kalır (status `replaced`), mesaj geçmişinde görünmez.

---

## ADR-003 — callback_data'da kısa sayısal anahtar
**Durum:** Kabul · 2026-12-18

**Bağlam:** Telegram `callback_data` en fazla 64 byte. A'nın `Draft.id` değeri SHA-256 hex, yani tek başına 64 karakter. `rw:` öneki eklenince sınır aşılır.

**Karar:** Her gönderilen taslak `drafts` tablosuna yazılır. `callback_data` = `<eylem>:<drafts.key>` (örnek `rw:42`). Eylemler: `rw` (yeniden yaz), `nx` (başka haber), `ok` (paylaşıldı).

**Gerekçe:** Sınır sorunu kalmaz. Bot yeniden başlasa bile butonlar çalışmaya devam eder, çünkü durum bellekte değil SQLite'ta.

**Sonuç:** Callback handler önce `drafts` kaydını bulur. Kayıt yoksa ya da `status != 'pending'` ise "Bu taslak artık geçerli değil" yanıtı verir.

---

## ADR-004 — Long polling, webhook yok
**Durum:** Kabul · 2026-12-18

**Bağlam:** Bot mevcut sunucuda ayrı bir container'da çalışacak. Webhook için alan adı, TLS ve açık port gerekir.

**Karar:** grammY `bot.start()` ile long polling.

**Gerekçe:** Altyapı gerektirmez. Günde birkaç etkileşim için performans farkı yok.

**Sonuç:** Aynı token ile iki süreç aynı anda çalışamaz (409 Conflict). Local geliştirme için **ayrı bir test botu ve test grubu** kullanılır. Sunucudaki gerçek bot farklı token'la çalışır.

---

## ADR-005 — B'nin tabloları aynı SQLite dosyasında, ayrı bağlantıyla
**Durum:** Kabul · 2026-12-18

**Bağlam:** A'nın `ContentStorage` sınıfı her `generateDraft` çağrısında kendi bağlantısını açıp kapatıyor. B'nin `drafts` ve `runs` tablolarına ihtiyacı var.

**Karar:** B, `DB_PATH` dosyasını kendi `BotStorage` sınıfıyla açar ve yalnızca kendi tablolarını oluşturur. A'nın tablolarına doğrudan SQL ile dokunmaz.

**Gerekçe:** Tek volume ve tek yedek dosyası. WAL modunda aynı süreçteki birden fazla bağlantı sorunsuz çalışır. A'nın iç yapısına (`storage.db`) bağımlılık oluşmaz.

**Sonuç:** Şema değişirse yalnızca kendi tablolarımız için `CREATE TABLE IF NOT EXISTS` yeterli. Migration aracı yok.

---

## ADR-006 — Taslak üretimi tek seferde bir tane (mutex)
**Durum:** Kabul · 2026-12-18

**Bağlam:** `generateDraft` seen_items'a üretim sonunda yazıyor. Cron ile `/taslak` ya da iki buton tıklaması çakışırsa iki çağrı aynı haberi seçebilir. Ayrıca her çağrı birkaç LLM isteği demek; ücretsiz kota sınırlı.

**Karar:** `draftService` içinde süreç genelinde tek bir kilit. Komut/buton ikinci istek gelirse hemen reddeder. Cron meşgule denk gelirse 2 dakika sonra bir kez tekrar dener (ADR-013). Yavaş üretimde ne olacağı ADR-011'de.

**Gerekçe:** En basit doğru çözüm. Kuyruk sistemine ihtiyaç yok.

**Sonuç:** Kullanıcıya "meşgul" mesajı gösterilir. Kilit `finally` içinde mutlaka serbest bırakılır.

---

## ADR-007 — Docker imajı `node:24-bookworm-slim`
**Durum:** Kabul · 2026-12-18

**Bağlam:** `better-sqlite3` native bir modül. Alpine (musl) üzerinde prebuilt binary bulunamayabilir ve derleme gerekebilir. Projenin `engines` alanı Node 24 istiyor.

**Karar:** `node:24-bookworm-slim`. Prebuilt binary inmezse multi-stage build'de `python3 make g++` kurulur, çalışma imajına yalnızca `node_modules` kopyalanır.

**Gerekçe:** glibc tabanlı imajda native modül sorunları daha az. Slim varyantı boyutu makul tutar.

---

## ADR-008 — "Üretildi = gönderildi" davranışını kabul ediyoruz
**Durum:** Kısmen yerine geçti: ADR-017 · 2026-12-18

**Bağlam:** A'nın `generateDraft` fonksiyonu, `recordAsSeen` varsayılan `true` olduğu için haberi üretildiği anda `seen_items` tablosuna yazıyor. "Başka haber" ile reddedilen taslak da 14 gün tekrar gelmiyor ve kategori rotasyonunu etkiliyor.

**Karar:** Varsayılan davranış korunur. B, "Paylaşıldı" butonunda ek olarak `markDraftAsSent(draft)` çağırır (`sent_at` paylaşım anına çekilir). Reddedilen haberi geri getirme özelliği yapılmaz.

**Gerekçe:** Reddedilen haberin ertesi gün tekrar önerilmesi zaten istenmeyen bir durum. A'nın koduna dokunmadan çalışır.

**Sonuç:** Deneme döneminde çok sayıda "Başka haber" tıklanırsa aday havuzu daralabilir. Gözlemlenirse A ile birlikte yeniden değerlendirilir.

---

## ADR-009 — Kalıcı volume `/app/storage`, `/app/data` değil
**Durum:** Kısmen yerine geçti: ADR-020 · 2026-12-18

**Bağlam:** A'nın varsayılan veritabanı yolu `data/haber-botu.sqlite`. Ama `data/` klasöründe repoda takip edilen `sources.json` da var. Volume `/app/data` klasörüne bağlanırsa imajdaki `sources.json` ya gizlenir ya da volume'daki eski kopya kalır. Kaynak listesi güncellemesi sessizce devreye girmez.

**Karar:** Container'da `DB_PATH=/app/storage/haber-botu.sqlite` ve volume `/app/storage` klasörüne bağlanır. Localde de `.env` içinde `DB_PATH=./storage/haber-botu.sqlite`.

**Gerekçe:** Kod (sources.json dahil) imajla, durum volume ile gelir. Karışmaz.

**Sonuç:** README'de kaynak ekleme adımı: `sources.json` düzenle → imajı yeniden build et.

---

## ADR-010 — Gizli ve gizli olmayan ayarlar ayrı
**Durum:** Kabul · 2026-12-18 · Güncellendi 2026-12-19 (chatId yalnızca env'de)

**Karar:** Token, API anahtarları ve **ortama özgü** değerler `.env` dosyasında: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `GEMINI_API_KEY`, `BREVO_API_KEY`. Ortamdan bağımsız ayarlar `config.json` dosyasında: zamanlama, saat dilimi, kanal açma/kapama, e-posta alıcıları. `chatId` config.json'da **yer almaz**.

**Gerekçe:** Proje belgesi kanal açmanın koda dokunmadan yapılmasını istiyor. Gizli bilgiler repoya girmemeli. İlk sürümde chatId hem config'te hem env'de olabiliyordu; test ve prod grupları farklı olduğundan iki kaynak, hangisinin geçerli olduğunu karıştırır. Tek kaynak: env.

**Sonuç:** `config.json` repoda varsayılanlarla durur ve her ortamda aynıdır. `TELEGRAM_CHAT_ID` boşsa bot yalnızca `/id` modunda açılır.

---

## ADR-011 — Yavaş üretim: sonuç asla çöpe atılmaz
**Durum:** Kabul · 2026-12-19 (ilk sürümdeki "90 sn'de kes" yaklaşımının yerine)

**Bağlam:** `generateDraft` iptal edilemiyor ve haberi üretim anında `seen_items`'a yazıyor. İlk tasarımda 90 saniyede hata gösterip sonucu yok sayıyorduk. Bu durumda haber 14 gün boyunca sessizce yanıyor, kullanıcı da yersiz bir hata görüyordu.

**Karar:**
- 45 saniyede ara durum: yer tutucu mesaj (ya da callback'te mesaj altı) "⏳ Hâlâ hazırlanıyor…" olarak güncellenir.
- Sonuç ne zaman gelirse gelsin ilgili mesaja yazılır.
- Sert sınır 3 dakika (`config.hardTimeoutMs = 180000`). Aşılırsa kullanıcıya hata gösterilir ve kilit açılır. Arka planda sonradan gelen sonuç `drafts` tablosuna `late` durumuyla kaydedilir ve gruba "Geç gelen taslak" olarak ayrı mesajla gönderilir. Haber yine boşa gitmez.

**Sonuç:** Kabul kriterindeki 60 saniye çoğu durumda tutar. Tutmadığında kullanıcıya dürüst bir ara durum göstermek, hata gösterip haberi kaybetmekten iyidir. `late` durumundaki taslaklar da işlem yapılabilir sayılır: callback'ler `status ∈ {pending, late}` kabul eder ve `pendingForDay` her iki durumu da döndürür.

---

## ADR-012 — Kanal yönlendirmesi: e-posta yalnızca sabah taslağını alır
**Durum:** Kabul · 2026-12-19

**Karar:**

| Tetikleyici | Telegram | E-posta |
|---|---|---|
| cron (sabah) ve açılış telafisi | yeni mesaj | ✓ (açıksa) |
| `/taslak` | yeni mesaj | ✗ |
| Yeniden yaz / Başka haber | aynı mesaj güncellenir | ✗ |
| Paylaşıldı | mesaj güncellenir | ✗ |

**Gerekçe:** E-posta günlük bir özet gibi kalır, gelen kutusu kalabalıklaşmaz. Etkileşim Telegram'da yaşanır.

**Sonuç:** `channels.broadcast(draft)` yalnızca `trigger ∈ {cron, startup}` iken çağrılır. Diğer durumlarda doğrudan `telegramChannel` kullanılır.

---

## ADR-013 — Kaçırılan sabah telafisi ve tek tekrar
**Durum:** Kabul · 2026-12-19

**Karar:**
- **Açılış telafisi:** Bot açıldığında yerel saat 09:00 ile 12:00 arasındaysa ve bugün `trigger ∈ {cron, startup}` olan başarılı bir çalışma yoksa bir kez `trigger: 'startup'` ile üretir.
- **Tek tekrar:** cron çalışması meşgul kilide (ADR-006) ya da geçici bir hataya (HTTP 429, 5xx, `RESOURCE_EXHAUSTED`, ağ hatası) denk gelirse 2 dakika sonra **bir kez** tekrar dener. Kalıcı hatalarda (anahtar yok, aday kalmadı) tekrar yok, doğrudan gruba bildirilir.

**Gerekçe:** Deploy ya da yeniden başlatma sabaha denk gelirse taslak kaybolmaz. Ücretsiz kotada dakika sınırı geçicidir ve kısa bir bekleme çoğu zaman yeter. Tekrar sayısını 1'de tutmak kotayı korur.

---

## ADR-014 — Günde bir haber: biri paylaşılınca diğer bekleyenler kapanır
**Durum:** Kabul · 2026-12-19

**Bağlam:** Aynı gün hem sabah taslağı hem `/taslak` ile üretilen taslaklar bekleyebilir. Proje "günde 1 haber" diyor.

**Karar:** Bir taslak "Paylaşıldı" olunca aynı yerel güne ait diğer `pending` taslakların durumu `closed` olur. Klavyeleri kaldırılır ve altlarına "ℹ️ Bugünün haberi paylaşıldı." notu eklenir.

**Gerekçe:** WhatsApp'a aynı gün iki haber gitmesi önlenir. Ekip hangi taslağın geçerli olduğunu düşünmek zorunda kalmaz.

**Sonuç:** `drafts` tablosuna yerel gün (`day`, `YYYY-MM-DD`, Europe/Istanbul) eklenir. Kapatma işlemindeki Telegram hataları (mesaj silinmiş vb.) yutulur.

---

## ADR-015 — Yarım kalan çalışmalar açılışta işaretlenir
**Durum:** Kabul · 2026-12-19

**Karar:** Bot açılırken `runs` tablosunda `status='running'` kalmış kayıtlar `interrupted` olarak işaretlenir. SIGTERM/SIGINT geldiğinde süren bir üretim varsa en fazla 10 saniye beklenir, sonra çıkılır.

**Gerekçe:** `/durum` yanlış bilgi göstermez. Deploy sırasında yarıda kalan iş görünür olur.

---

## ADR-016 — Kullanıcıya gösterilen hata mesajları eşleme tablosundan gelir
**Durum:** Kabul · 2026-12-19

**Karar:** `src/services/errors.js` içinde `classifyError(err) → { code, userMessage, transient }`. A'nın hata metinleri ve SDK hataları bu tabloyla eşlenir (bkz. `spec.md` §2). Grupta ham hata metni gösterilmez, ham metin yalnızca loga yazılır.

**Gerekçe:** A'nın mesajları teknik ve ASCII Türkçe. Ekip "ne oldu, ne yapmalıyım" sorusunun cevabını görmeli. `transient` alanı ADR-013'teki tekrar kararını besler.

---

## ADR-017 — "Paylaşıldı" butonunda `markDraftAsSent` çağrılmayacak
**Durum:** Kabul · 2026-12-19 (ADR-008'in `markDraftAsSent` maddesinin yerine)

**Bağlam:** Kişi A'nın kodu incelendiğinde `markDraftAsSent(draft)` fonksiyonunun (`src/content/index.js:303-308`, `src/content/storage.js:99,106-112`) `ON CONFLICT DO UPDATE` ile `seen_items.published_at` alanını `null` yaptığı ve orijinal İngilizce RSS başlığını Türkçe taslak başlığıyla (`draft.title`) ezdiği görüldü. Bu durum A'nın benzer başlık elemesini (`filter.js:106,150`) zayıflatıyor.

**Karar:** "Paylaşıldı" (`ok`) butonunda `markDraftAsSent` çağrılmayacak. Haber zaten üretim anında `recordAsSeen: true` ile `seen_items` tablosuna yazıldığı için bu çağrı zorunlu değildir.

**Gerekçe:** A'nın alanına (`src/content/`) dokunmadan benzerlik elemesini korumak ve mevcut `seen_items` kaydını bozmamak.

**Sonuç:** Paylaşım bilgisi yalnızca B'nin `drafts` tablosunda (`status='shared'`, `shared_by`, `updated_at`) tutulur. Hata Kişi A'ya `docs/state.md` üzerinden bildirilir.

---

## ADR-018 — WhatsApp paylaşım bağlantısında `api.whatsapp.com/send` kullanımı
**Durum:** Kabul · 2026-12-20

**Bağlam:** `https://wa.me/?text=...` kısa bağlantısı yönlendirme sırasında bazı istemcilerde (özellikle Windows WhatsApp Desktop testinde gözlemlenebilen durumlarda) UTF-8 emoji karakterlerinin bozulmasına neden olabiliyor.

**Karar:** `buildWhatsAppLink(text)` (`src/services/render.js`) `wa.me` yerine doğrudan `https://api.whatsapp.com/send?text=<encodeURIComponent(text)>` bağlantısı üretir.

**Gerekçe:** Ara yönlendirme olmadan URL-encode edilmiş metin doğrudan hedef uç noktaya aktarılır; emoji ve satır sonları daha tutarlı korunur.

**Sonuç:** Inline klavye ve render testleri güncellendi. Windows WhatsApp Desktop üzerinde emoji davranışı canlı testte ayrıca doğrulanacaktır.

---

## ADR-019 — Manuel taslak üretimi için hız sınırlama (rate limiting)
**Durum:** Kabul · 2026-12-20

**Bağlam:** Gruptaki kullanıcıların art arda `/taslak` göndermesi veya *Yeniden yaz* / *Başka haber* butonlarına basması Gemini ücretsiz katman kotasını hızla tüketebilir.

**Karar:**
- `config.json` içine `manualCooldownMs` (varsayılan `30000`, 30 sn) ve `dailyManualLimit` (varsayılan `15`, yerel güne göre) eklendi.
- Sınırlar yalnızca `trigger ∈ {command, button}` için uygulanır; zamanlanmış `cron` ve açılış telafisi (`startup`) muaftır.
- `BUSY` ve `RATE_LIMITED` hataları günlük sayıma ve cooldown referansına (`countManualRunsForDay`, `lastManualRun`) dahil edilmez.
- Aşımda `RateLimitError` fırlatılır ve `classifyError` tarafından `RATE_LIMITED` (`transient: false`) olarak kullanıcıya net Türkçe mesajla döndürülür.
- `dailyManualLimit > 0` ise `/durum` çıktısında `Bugünkü manuel kullanım: X / Y` satırı gösterilir.

**Gerekçe:** Kota koruması sağlanırken sabah taslağı akışı etkilenmez; bellek içi `lastManualAtMs` ile SQLite `lastManualRun` birlikte kullanılarak yeniden başlatma sonrası da cooldown korunur.

**Sonuç:** `draftService`, `botStorage`, `errors`, `config` ve `/durum` güncellendi.

---

## ADR-020 — `storage/sources.json` seed modeli, Telegram kaynak yönetimi ve admin yetki kontrolü
**Durum:** Kabul · 2026-12-20 (ADR-009'un kaynak güncelleme akışının yerine; `/app/storage` volume kararı korunur)

**Bağlam:** ADR-009 kapsamında `data/sources.json` imajdan okunduğu için her kaynak ekleme veya silme işleminde Docker imajının yeniden derlenmesi (`docker compose up -d --build`) gerekiyordu. Ekip kaynak yönetimini Telegram üzerinden güvenli biçimde yapmak istiyor.

**Karar:**
- `data/sources.json` ilk açılış seed dosyası olarak repoda kalır. Çalışma anındaki kaynak dosyası `SOURCES_PATH` ortam değişkeninden okunur (varsayılan: `DB_PATH` klasöründeki `sources.json`, Docker'da `/app/storage/sources.json`).
- `createSourcesService` (`src/services/sourcesService.js`) açılışta `ensureInitialized()` ile dosya yoksa seed'den kopyalar; var olan dosyayı hiçbir zaman ezmez.
- Yazma işlemleri (`add`, `remove`) promise kuyruğunda sırayla ve aynı dizinde geçici dosya (`${sourcesPath}.${pid}.${ts}.tmp`) → `rename` atomik yazımıyla gerçekleştirilir.
- `add`: kategori (`ai`, `dev`, `gaming`, `career`), `http:`/`https:` URL, ad (`1–80` karakter), yinelenen ad/normalize URL ve canlı RSS (`fetchSourceFeed`) doğrulaması yapar; doğrulama başarısızsa kaydetmez.
- `remove`: ad (büyük/küçük harf duyarsız) veya normalize URL ile siler; listede en az 1 kaynak kalmasını zorunlu kılar.
- Yetki: `/kaynak_ekle` ve `/kaynak_sil` yalnızca grup yöneticilerine (`creator`/`administrator`), anonim grup yöneticisine (`GroupAnonymousBot` ve `senderChat.id === chat.id`) veya `TELEGRAM_ADMIN_IDS` listesindeki kullanıcılara açıktır (`isGroupAdmin`, API hatasında fail-closed `false`). `/kaynak_test` LLM çağırmadığı için gruptaki herkese açıktır ve eşzamanlı boolean kilitle korunur.

**Gerekçe:** Rebuild gerekmeden dinamik kaynak yönetimi sağlanır, kalıcı volume (`/app/storage`) yapısı korunur ve `src/content/` klasörüne dokunulmaz (`draftService` `config.sourcesPath` iletir).

**Sonuç:** Yeni komutlar (`/kaynak_ekle`, `/kaynak_sil`, `/kaynak_test`), yeni `.env` değişkenleri (`TELEGRAM_ADMIN_IDS`, `SOURCES_PATH`) ve birim testleri eklendi.
