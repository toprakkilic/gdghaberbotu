# Çalışma günlüğü

Yalnızca sona ekle. Biçim: `## YYYY-MM-DD — kısa başlık`, altında ne yapıldı / neden / dikkat.

---

## 2026-12-18 — Planlama ve A'nın kodunun incelenmesi

**Ne yapıldı**
- Kişi A'nın `main`'deki içerik hattı incelendi. `npm test` → 17/17 geçti.
- Sözleşme gerçek koda göre `docs/spec.md` dosyasına yazıldı.
- Mimari (`docs/architecture.md`), kararlar (ADR-001…010) ve faz planı (`docs/plan.md`) oluşturuldu.

**İncelemede çıkanlar**
- `Draft.id` 64 karakterlik SHA-256 hex. Telegram `callback_data` 64 byte sınırına sığmıyor → ADR-003 (kısa sayısal anahtar).
- `Draft.text` makale metni değil, WhatsApp biçimindeki nihai mesaj. Telegram önizlemesi alanlardan ayrıca üretilecek (ADR-001, ADR-002).
- Haber üretildiği anda `seen_items`'a yazılıyor → ADR-008 ile kabul edildi.
- Varsayılan `DB_PATH` `data/` içinde, orada `sources.json` da var → volume çakışması riski, ADR-009.
- `samples/` klasörü repoda yok; A'ya iletildi.

**Sıradaki:** F0.

---

## 2026-12-19 — Mimari review (geliştirme öncesi)

**Ne yapıldı**
- Paket koda karşı yeniden gözden geçirildi. F0–F1 için yeterliydi; F2 öncesi boşluklar kapatıldı.
- İlk tasarımdaki hata düzeltildi: 90 sn'de kesip sonucu yok saymak, `seen_items`'a yazılmış haberi sessizce yakıyordu → ADR-011.
- Kişi B ile birlikte karar verildi: ADR-011 (yavaş üretim), ADR-012 (e-posta yalnızca sabah), ADR-013 (telafi + tek tekrar), ADR-014 (günde bir haber).
- Ek düzeltmeler: chatId tek kaynak env (ADR-010 güncellendi), ADR-015 (interrupted runs), ADR-016 (hata eşleme tablosu, spec §2).
- Plan: F2 → F2a + F2b. F1'e `errors.js` eklendi. BotFather "Allow Groups" kapatma adımı README görevine eklendi.
- Akış Whiteboard'a çizildi: https://claude.ai/artifact/GJ6yt8EkBAET1asFAvTEsm

**Sıradaki:** F0.

---

## 2026-12-19 — Paket eksiği giderildi

- Paketin repo adresini içermediği fark edildi. `AGENTS.md` içine "Repo ve kurulum" bölümü (adres, `git pull` uyarısı, klon/branch/test komutları) ve `state.md` içine "Repo" bölümü eklendi.
- Repo erişimi (yazma izni mi, fork mu) açık soru olarak kaydedildi.

---

## 2026-12-19 — F0 Hazırlık ve iskelet

**Ne yapıldı**
- `toprakkilic/gdghaberbotu` (`main`, `1540f4c`) `C:\Users\alihe\gdghaberbotu` konumuna klonlandı, `feature/haber-botu-dagitim` dalı açıldı.
- Tasarım paketi kopyalandı ve commit edildi (`3802f20`).
- `grammy@1.48.0` ve `node-cron@4.6.0` kuruldu. Node v22.20.0 üzerinde `npm ci` ve `npm test` (17/17) sorunsuz geçti.
- `package.json` (`start`, `dev`), `.env.example`, `.gitignore` (`storage/`), `config.json`, `src/config/index.js`, `src/services/logger.js`, `src/bot/createBot.js`, `src/index.js`, `tests/config.test.js` eklendi.
- A'nın kodu incelendiğinde bulunan `markDraftAsSent` sorunu için **ADR-017** yazıldı; ADR-008 güncellendi, ADR-011'e `late` notu eklendi, `spec.md` §2 tablosu güncellendi.

**Dikkat**
- Yerel Node sürümü `v22.20.0` (`EBADENGINE` uyarısı normal); `Dockerfile` Node 24 kalacak.
- Docker 28.1.1 yüklü.
- Canlı `/id` denemesi token/.env hazır olunca kullanıcı tarafından yapılacak.

**Sıradaki:** F1.

---

## 2026-12-19 — F1 Render, botStorage, errors ve time

**Ne yapıldı**
- `src/services/time.js`: `Intl.DateTimeFormat('en-CA', ...)` (`formatToParts`, `hourCycle: 'h23'`) ile `getLocalDay` (`YYYY-MM-DD`) ve `getLocalTime` (`HH:MM`) yardımcıları yazıldı.
- `src/services/botStorage.js`: `BotStorage` sınıfı ve `createBotStorage` factory'si eklendi (`better-sqlite3`, ayrı bağlantı, `journal_mode = WAL`, `busy_timeout = 5000`, `:memory:` dışında üst klasör oluşturma). `drafts`/`runs` şeması ve indeksleri (`docs/architecture.md` §3) kuruldu; `saveDraft`, `getDraft` (`draft` alanı JSON parse edilmiş), `attachMessage`, `setStatus`, `pendingForDay` (`pending` ve `late` dahil, ADR-011), `chain` (döngü korumalı benzersiz `draft_id` zinciri), `startRun`, `finishRun`, `lastRun`, `hasMorningRun` (saat dilimi sınırına duyarlı), `markInterruptedRuns` (ADR-015) ve `close` uygulandı.
- `src/services/render.js`: `escapeHtml`, `renderTelegramHtml` (`CATEGORY_EMOJI` doğrudan `../content/formatter.js`'den, önizleme alanlardan ayrı, `<pre>` içinde ham `draft.text`, `sharedBy`/`sharedAt`/`closedNote`/`lateNote`/`slowNotice` destekli), `buildWhatsAppLink` ve `renderEmail` yazıldı.
- `src/services/errors.js`: `BusyError`, `HardTimeoutError` ve `classifyError` (`docs/spec.md` §2 tablosundaki tüm satırlar, küçük harf eşleme, `status`, `code`, `cause.code`, `dogrulamadan gecemedi` desteği) eklendi.
- Birim testler eklendi: `tests/time.test.js`, `tests/render.test.js`, `tests/botStorage.test.js`, `tests/errors.test.js`. `npm test` → 40/40 geçti (A'nın 17 + F0'ın 6 + F1'in 17 testi).

**Dikkat**
- `src/content/` klasörüne dokunulmadı.
- `getLocalTime` içinde gece yarısının `24:00` dönmemesi için `hourCycle: 'h23'` kullanıldı.
- `hasMorningRun`, UTC gün dönümü farkını kaçırmamak için ±1 günlük pencere sorgulayıp `getLocalDay` ile yerel güne göre filtreliyor.

**Sıradaki:** F2a.

---

## 2026-12-19 — F2a draftService, channels ve notifier

**Ne yapıldı**
- `src/services/draftService.js`: `createDraftService({ storage, generate, clock, timers, config, logger, onLate })` eklendi; `{ run, isBusy, waitForActive }` döndürür.
  - Mutex (ADR-006): `Symbol` token tabanlı tek aktif ön plan kilidi; eşzamanlı `command`/`button` istekleri beklemeden sınıflandırılmış `BusyError` alır, `cron` `retryDelayMs` sonra `attempt = 2` ile tek kez tekrar eder.
  - Ara durum ve sert sınır (ADR-011): `slowNoticeMs` (45000 ms) sonunda `onSlow?.()` çağrılır (senkron/asenkron hataları yutulup loglanır); `hardTimeoutMs` (180000 ms) sonunda `TIMEOUT` kaydedilip kilit açılır ve `HardTimeoutError` fırlatılır. Arka plandaki çağrı izlenmeye devam eder: sonradan başarılı olursa `status: 'late'` olarak kaydedilir, `runs` satırı metriklerle `ok` olarak güncellenir, tek satır JSON log atılır ve `await onLate?.({ draft, key, runId, trigger })` çağrılır. Hata verirse `unhandledRejection` oluşmadan `runs` satırı `error` olarak güncellenir ve loglanır.
  - Tekrar (ADR-013): yalnızca `trigger === 'cron'` ve `attempt === 1` iken `classified.transient === true` veya `BusyError` durumunda `retryDelayMs` (120000 ms) bekleyip tek kez `attempt = 2` dener; kalıcı hatada (`NO_API_KEY`, `TIMEOUT` vb.) tekrar yapılmaz.
  - Kapanış desteği (ADR-015): `waitForActive(maxMs = 10000)` aktif ve geç kalan arka plan üretimlerini en fazla `maxMs` bekler.
- `src/channels/index.js`: `createChannels({ telegram, email = null, logger })` eklendi. `broadcast(draft, meta)` `Promise.allSettled` ile Telegram ve (varsa) e-postaya gönderir; bir kanal hatası diğerini engellemez ve loglanır. `telegramOnly(draft, meta)` yalnızca Telegram'a gönderir (ADR-012).
- `src/services/notifier.js`: `createNotifier({ sendMessage, logger })` eklendi. `notifyError(classified)` yalnızca `classified.userMessage` (ham hata metni asla değil; boşsa sabit Türkçe yedek mesaj) gönderir; gönderim hatasını yakalayıp loglar.
- Birim testler eklendi: `tests/draftService.test.js` (10 test, sahte `clock`/`timers` ve `:memory:` `BotStorage`), `tests/channels.test.js` (4 test), `tests/notifier.test.js` (2 test). `npm test` → 56/56 geçti.

**Dikkat**
- `src/content/` klasörüne dokunulmadı; yeni npm paketi eklenmedi.
- Token tabanlı kilit serbest bırakma sayesinde, zaman aşımına uğrayıp kilidi açmış bir üretimin geç tamamlanması, o sırada başlamış yeni bir üretimin kilidini yanlışlıkla düşürmez.
- `draftService` içinde `config.dbPath` tanımlıysa `generate` seçeneklerine iletilir.

**Sıradaki:** F2b.

---

## 2026-12-19 — F2b Telegram kanalı, yetki middleware, klavye ve /taslak

**Ne yapıldı**
- `src/bot/auth.js`: `createAuthMiddleware(config)` eklendi. Yetkili sohbet (`String(ctx.chat?.id) === String(config.telegramChatId)`) dışındaki tüm güncellemeler (komutlar, `callback_query`, mesajlar) sessizce yok sayılır; tek istisna `ctx.message?.text` değeri `/^\/id(?:@\w+)?(?:\s|$)/` ile eşleşen `/id` komutu ve `(!config.telegramChatId || !config.isProduction)` koşuludur (`idOnlyMode`'da `/id` dışındaki komutlar da reddedilir).
- `src/bot/keyboard.js`: `buildDraftKeyboard(key, draft)` eklendi (`docs/architecture.md` §4'teki 3 satır: `wa.me` paylaşım linki, `rw:<key>` / `nx:<key>`, `ok:<key>`).
- `src/channels/telegramChannel.js`: `createTelegramChannel` ve `isMessageNotModifiedError` eklendi. `send`, `sendRaw`, `update`, `replaceWithDraft`, `markShared`, `close`, `editMessage` metotları `parse_mode: 'HTML'` ve `link_preview_options: { is_disabled: true }` kullanır; `"message is not modified"` hatası yutulur, `close` silinmiş mesaj gibi Telegram hatalarını yakalayıp loglar (ADR-014).
- `src/bot/commands.js`: `createCommandHandlers` eklendi. `handleId` sohbet ID'sini HTML `<code>` içinde döner. `handleTaslak` `"⏳ Taslak hazırlanıyor…"` yer tutucusu gönderir, `onSlow`'da aynı mesajı `"⏳ Hâlâ hazırlanıyor…"` yapar, başarıda `replaceWithDraft` ile aynı mesajı taslak + klavyeye dönüştürür ve `storage.attachMessage` bağlar, hatada `classified.userMessage` ile klavyesiz günceller.
- `src/bot/createBot.js` ve `src/index.js`: `auth` ilk middleware olarak bağlandı; `/id` ve `/taslak` komutları bağlandı; `src/index.js` içinde `storage`, `telegramChannel` (`bot.api` üzerinden), `draftService` (`onLate` ile geç taslak teslimi, ADR-011), `channels` ve `notifier` kuruldu. Kapanışta `bot.stop()` ardından `storage.close()` çağrılır.
- Birim testler eklendi: `tests/auth.test.js` (7 test) ve `tests/telegramChannel.test.js` (9 test). `npm test` → 72/72 geçti.

**Dikkat**
- `src/content/` klasörüne dokunulmadı; yeni npm paketi eklenmedi.
- Yetkisiz `callback_query` güncellemelerinde `ctx.callbackQuery.message.text` `/id` olsa bile sızıntı olmaması için `ctx.message?.text` kontrol edildi.
- `replaceWithDraft` hatasının taslak üretim hatası sanılmaması için `handleTaslak` içinde ayrı `try/catch` kullanıldı.
- Canlı `/taslak` testi ve gerçek süre ölçümü kullanıcı tarafından test grubunda yapılacak.

**Sıradaki:** F3.

---

## 2026-12-19 — F3 Inline buton callback'leri (rw, nx, ok)

**Ne yapıldı**
- `src/bot/callbacks.js`: `CALLBACK_DATA_PATTERN` (`/^(rw|nx|ok):(\d+)$/`) ve `createCallbackHandler({ storage, draftService, telegramChannel, logger })` eklendi.
  - `ctx.match` (yoksa `ctx.callbackQuery?.data`) üzerinden `action` ve güvenli pozitif tamsayı `key` ayrıştırılır; geçersiz/eksik `key` veya `status ∉ {'pending', 'late'}` ise `"Bu taslak artık geçerli değil."` (`show_alert: false`) yanıtı döner (ADR-011).
  - `rw` (Yeniden yaz): anında `"✍️ Yeniden yazılıyor…"` yanıtı, `draftService.run({ trigger: 'button', sameItemId: record.draft_id, parentKey: key, onSlow })`; `onSlow` mevcut mesaja `slowNotice: true` (ve `late` ise `lateNote: true`) ekler. Başarıda eski kayıt `replaced` yapılır ve `telegramChannel.replaceWithDraft` ile aynı mesaj yeni `key` ve klavyeyle güncellenir. Hatada (`CACHE_MISS`, `BUSY` vb.) `onSlow` gösterildiyse eski taslak ve klavyesi geri çizilir (eski `lateNote` korunur) ve `telegramChannel.sendRaw(classified.userMessage)` ile uyarı gönderilir.
  - `nx` (Başka haber): `"🔄 Başka haber aranıyor…"` yanıtı ve `excludeIds: storage.chain(key)` (`sameItemId` yok) ile aynı akış.
  - `ok` (Paylaşıldı): **ADR-017 gereği `markDraftAsSent` çağrılmaz.** Durum ilk `await` öncesinde yeniden kontrol edilip `storage.setStatus(key, 'shared', sharedBy)` yazılır (`sharedBy`: `first_name` + `last_name` / `first_name` / `username` / `'Bilinmeyen kullanıcı'`), `markShared` ile klavye kaldırılır, `"✅ Paylaşıldı olarak işaretlendi."` yanıtı verilir. Aynı günün diğer `pending` ve `late` taslakları `closed` yapılır ve `close` çağrılır (hatalar yutulup loglanır, ADR-014).
  - Eşzamanlı güvenlik: `rw`/`nx` sürerken eski taslak `shared`/`closed` olmuşsa yeni taslak paylaşılmış mesajı ezmeden `telegramChannel.send` ile ayrı gönderilir (ADR-011).
- `src/bot/createBot.js`: `storage`, `draftService` ve `telegramChannel` verildiğinde `bot.callbackQuery(CALLBACK_DATA_PATTERN, createCallbackHandler(...))` bağlandı.
- `tests/callbacks.test.js`: 11 yeni birim test eklendi (geçersiz/olmayan `key`, `shared`/`closed`/`replaced`, `rw` başarı + `onSlow`, `nx` tam zincir `excludeIds`, `late` üzerinde `rw`/`ok`, `ok` `shared_by` öncelikleri + aynı gün kapatma + farklı gün açık kalma + `markDraftAsSent` yok kontrolü, `close` hatası yutulması, `CACHE_MISS` sonrası `onSlow` temizliği, `BUSY`, `createBot` bağlantısı, eşzamanlı `ok` sonrası `rw` ezmeme). `npm test` → 83/83 geçti.

**Dikkat**
- `src/content/` klasörüne dokunulmadı; yeni npm paketi eklenmedi.
- `sendRaw(classified.userMessage)` HTML parse mode olmadan gönderilir; böylece `CACHE_MISS` mesajındaki çift tırnaklar ve özel karakterler bozulmadan görünür.
- Canlı test grubunda buton akışları ve telefonda en uzun taslakla `wa.me` linki kullanıcı tarafından denenecek.

**Sıradaki:** F4.

---

## 2026-12-19 — F4 Zamanlama, telafi, /durum, /kaynaklar ve hata yakalayıcılar

**Ne yapıldı**
- `src/scheduler.js`: `shouldRunCatchUp({ now, config, storage })` saf fonksiyonu ve `createScheduler({ config, storage, draftService, channels, notifier, cronLib, clock, logger })` eklendi.
  - Telafi penceresi `config.morningStart || '09:00'` ile `config.catchUpUntil || '12:00'` arasında yerel saat (`HH:MM`) sözlük karşılaştırmasıyla ve `!storage.hasMorningRun(day)` koşuluyla değerlendirilir (`SCHEDULE_OVERRIDE` ile `config.schedule` değişse de telafi penceresi etkilenmez, ADR-013).
  - `start()`, `node-cron` v4 `schedule` metodunu `timezone`, `noOverlap: true` ve `name: 'morning-draft'` seçenekleriyle çağırır. Tetiklenince `draftService.run({ trigger: 'cron' })` → `channels.broadcast(draft, { key, trigger })` (ADR-012) çalıştırır; hatada `classifyError` çıktısını loglar ve `notifier.notifyError(classified)` çağırır, süreç düşmez.
  - `runCatchUpIfNeeded()` koşul doğruysa `trigger: 'startup'` ile aynı akışı çalıştırır. `getNextRun()` ve `stop()` (`stop` + `destroy`) görev yaşam döngüsünü yönetir.
- `src/bot/commands.js`: `createCommandHandlers` içine `storage`, `scheduler`, `loadSourcesFn = loadSources` (`../content/rssCollector.js`), `timezone` ve `clock` eklendi.
  - `handleDurum`: `storage.lastRun()` kaydını okunur Türkçe HTML olarak döndürür (yerel gün/saat, tetikleyici, deneme sayısı, sonuç, kaynak, toplam token, varsa hata kodu ve gizli bilgi kalıplarından temizlenip kısaltılmış hata, sonraki planlı çalışma zamanı veya `"Planlanmadı"`). Kayıt yoksa `"Henüz bir çalışma kaydı yok."` + sonraki çalışma zamanını yazar.
  - `handleKaynaklar`: `loadSourcesFn()` sonucunu kategori sırasına göre (`ai`, `dev`, `gaming`, `career`) `CATEGORY_EMOJI` ve Türkçe etiketlerle (`Yapay Zekâ`, `Yazılım`, `Oyun`, `Kariyer`) gruplar; `escapeHtml` ve `link_preview_options: { is_disabled: true }` uygular. Okuma hatasında loglar ve ham hata olmadan kısa Türkçe mesaj döner.
- `src/bot/createBot.js`: `scheduler` ve `loadSourcesFn` opsiyonlarını `createCommandHandlers`'a iletir; `storage` varsa `/durum`, her zaman `/kaynaklar` komutunu kaydeder.
- `src/index.js`:
  - `unhandledRejection` (loglar) ve `uncaughtException` (loglar ve `process.exit(1)`) dinleyicileri eklendi.
  - `notifier`, `telegramChannel.sendRaw(text)` ile (`parse_mode` olmadan düz metin, link önizlemesi kapalı) bağlandı.
  - Normal modda (`!config.idOnlyMode`) açılışta `storage.markInterruptedRuns()` (ADR-015) çağrılır, `scheduler.start()` başlatılır ve `bot.start({ onStart })` içinde polling döngüsünü bloklamadan `scheduler.runCatchUpIfNeeded()` tetiklenir (hatası yakalanıp loglanır). `idOnlyMode`'da cron ve telafi başlatılmaz.
  - Kapanışta (`SIGINT`/`SIGTERM`): `scheduler?.stop()`, `await draftService.waitForActive(10000)` (ADR-015), `await bot.stop()`, `storage.close()`, `process.exit(0)`.
- `tests/scheduler.test.js`: 15 yeni birim test eklendi (`shouldRunCatchUp` sınır saatleri ve `runs` koşulları, `createScheduler` seçenek/başarı/hata/telafi/`getNextRun`/`stop`/`broadcast` hatası, `handleDurum` kayıt yok/başarılı/hatalı + HTML escape + gizli bilgi maskeleme, `handleKaynaklar` gruplama + HTML escape + hata durumu, `createBot` bağlantısı). `npm test` → 98/98 geçti.

**Dikkat**
- `src/content/` klasörüne dokunulmadı (`loadSources` ve `CATEGORY_EMOJI` yalnızca import edildi); yeni npm paketi eklenmedi.
- Cron callback'i hatayı içeride yakalayıp Promise döndürür; böylece `node-cron` v4 `noOverlap: true` davranışı etkin çalışır ve `unhandledRejection` oluşmaz.
- `SCHEDULE_OVERRIDE`, `NO_API_KEY` hata akışı ve 09:00–12:00 telafi denemesi kullanıcı tarafından test grubunda yapılacak.

**Sıradaki:** F5.

---

## 2026-12-19 — F5 Brevo e-posta kanalı

**Ne yapıldı**
- `src/channels/emailChannel.js`: Ek paket eklemeden Brevo HTTP API (`fetch`) kullanan `createEmailChannel({ apiKey, from, to, senderName = 'GDG Haber Botu', fetchFn = fetch, logger = log })` eklendi.
  - `renderEmail(draft)` çıktısını (`{ subject, text, html }`) kullanarak `POST https://api.brevo.com/v3/smtp/email` isteğini `api-key`, `content-type: application/json`, `accept: application/json` başlıkları, `{ sender: { email: from, name: senderName }, to: to.map((email) => ({ email })), subject, textContent: text, htmlContent: html }` gövdesi ve `AbortSignal.timeout(15000)` ile gönderir.
  - 2xx dışı yanıtlarda `res.text()` güvenli şekilde okunup `apiKey` ve benzeri gizli bilgi kalıplarından temizlenir (`[REDACTED]`), tek satırda kısaltılır (`≤ 200` karakter), `err.status` atanır, `email_send_failed` loglanır ve `Brevo API hatası (<status>)...` hatası fırlatılır.
  - 2xx yanıtlarda JSON gövdesindeki `messageId` (varsa) `email_sent` olarak loglanır ve döndürülür; boş/JSON olmayan 2xx yanıtları (ör. 204) `null` ile başarılı kabul edilir.
- `src/index.js`: `config.channels.email.enabled` `true` iken `createEmailChannel({ apiKey: config.brevoApiKey, from: config.channels.email.from, to: config.channels.email.to, logger: log })`, `false` iken `null` olarak `createChannels` içine bağlandı.
- ADR-012 doğrulaması: `channels` (`broadcast`) yalnızca `src/scheduler.js` (`cron`/`startup`) içinde çağrılıyor; `/taslak` (`src/bot/commands.js`), inline butonlar (`src/bot/callbacks.js`), `onLate` ve `notifier` (`src/index.js`) yalnızca `telegramChannel` kullanıyor.
- `tests/emailChannel.test.js`: 8 yeni birim/entegrasyon testi eklendi (istek URL/method/başlık/gövde/signal doğrulaması, özel `senderName` ve `204` yanıtı, `401` ve `503` yanıtlarında gövde kısaltma + `api-key` sızdırmama, `res.text()` hatası, `createChannels` ile `broadcast` vs `telegramOnly` vs `email: null` ve Brevo 500 sırasında Telegram'ın etkilenmemesi). `npm test` → 106/106 geçti.

**Dikkat**
- `src/content/` klasörüne dokunulmadı; yeni npm paketi eklenmedi (`nodemailer` yok).
- `api-key` hata mesajlarına veya loglara hiçbir koşulda yazılmıyor.
- Canlı Brevo gönderim testi doğrulanmış gönderen adresi ve `BREVO_API_KEY` ile kullanıcı tarafından yapılacak.

**Sıradaki:** F6.

---

## 2026-12-19 — F6 Dockerfile, compose.yaml ve README

**Ne yapıldı**
- `Dockerfile`: Tek aşamalı `node:24-bookworm-slim` imajı (ADR-007), `WORKDIR /app`, `npm ci --omit=dev`, `COPY . .`, `/app/storage` klasörünün `node:node` sahipliğiyle oluşturulması, `USER node`, `ENV NODE_ENV=production`, `CMD ["node", "src/index.js"]`.
- `.dockerignore`: `node_modules`, `.env`, `.env.*`, `storage`, `.git`, `.gitignore`, `*.pdf`, `samples`, `tests`, `docs`, `*.log`, editör/geçici dosyalar ve SQLite uzantıları dışlandı; `data/sources.json`, `README.md` ve `KULLANIM_KILAVUZU.md` imajda bırakıldı (ADR-009).
- `compose.yaml`: `gdg-haber-botu` servisi (`build: .`, `env_file: .env`, `environment: DB_PATH=/app/storage/haber-botu.sqlite, TZ=Europe/Istanbul, NODE_ENV=production`, `volumes: ./storage:/app/storage`, `restart: unless-stopped`, `json-file` log rotasyonu `10m`/`3`). Long polling nedeniyle `ports` eklenmedi (ADR-004).
- `README.md`: Türkçe dokümantasyon yazıldı — proje özeti, A/B mimari özeti ([KULLANIM_KILAVUZU.md](./KULLANIM_KILAVUZU.md) bağlantısıyla), komutlar ve butonlar, yerel kurulum, `.env` ve `config.json` tabloları, test botu/supergroup kurulumu ve BotFather **Allow Groups: kapalı** güvenlik adımı, kaynak ekleme (ADR-009), Docker/sunucu kurulumu (`chown -R 1000:1000 ./storage`), sık sorunlar (`409 Conflict`, Gemini `429`, `chatId`, `storage` izni, `DB_PATH` çakışması), katkı ve test.
- `docs/state.md`: F6 durumu `🟡 Dosyalar hazır; docker build ve compose doğrulaması bekliyor` olarak güncellendi; sıradaki faz `F7 — Uçtan uca deneme ve teslim` yapıldı.

**Dikkat**
- `src/content/` klasörüne dokunulmadı; yeni npm paketi eklenmedi; push/PR yapılmadı.
- Bu oturumda Docker build çalıştırılmadı; `docker build` ve `compose` doğrulaması üst ajan tarafından yapılacak (`better-sqlite3` derleme hatası çıkarsa çok aşamalı build'e geçilecek).
- `compose.yaml` içinde `environment` bloğu `.env` içindeki yerel `DB_PATH` ve `NODE_ENV` değerlerini ezer.

**Sıradaki:** F7 (Docker build/compose doğrulaması sonrasında).

---

## 2026-12-19 — Docker build ve son kod incelemesi

**Ne yapıldı**
- `docker build -t gdg-haber-botu .` (`node:24-bookworm-slim`, tek aşamalı) başarıyla tamamlandı.
- İmaj içinde `better-sqlite3` smoke testi çalıştırıldı: `sqlite_ok { n: 1 }`. (npm 11 `allowScripts` uyarısı verdi ancak native modül çalıştı.)
- Tüm B kodu (`main...HEAD`) spec, architecture ve ADR-003/006/010–017'ye karşı incelendi. Kritik hata, güvenlik açığı veya sert ADR ihlali bulunmadı.

**Sıradaki:** Kullanıcının canlı testleri (F0, F2b–F5), `docker compose up -d --build`, fork ve PR açma (F7).

---

## 2026-12-20 — Kaynak yönetim servisi, admin yetki kontrolü, rate limit ve WhatsApp bağlantısı

**Ne yapıldı**
- Önceki commit (`8abdcf6`) kapsamında `api.whatsapp.com/send` linki (ADR-018) ve manuel rate limiting (ADR-019: `manualCooldownMs: 30000`, `dailyManualLimit: 15`, `RateLimitError`, `botStorage.countManualRunsForDay`/`lastManualRun`, `config.sourcesPath`, `config.telegramAdminIds`) eklendi.
- `src/services/sourcesService.js`: `createSourcesService` eklendi (`ensureInitialized`, promise kuyruğu + `.tmp` → `rename` atomik yazım, `list`, `add` [kategori/URL/ad/yinelenen/canlı RSS doğrulaması], `remove` [ad veya normalize URL, son kaynak koruması], `testAll`). `src/content/` klasörüne dokunulmadı; yalnızca `rssCollector.js` import edildi.
- `src/bot/auth.js`: `createAuthMiddleware` korundu; `isGroupAdmin(ctx, config)` eklendi (`TELEGRAM_ADMIN_IDS`, anonim grup yöneticisi `GroupAnonymousBot` + `senderChat.id === chat.id`, `getChatMember` `creator`/`administrator`, API hatasında fail-closed `false`).
- `src/bot/commands.js`: `handleDurum` çıktısına `dailyManualLimit > 0` iken `Bugünkü manuel kullanım: X / Y` satırı eklendi; `handleKaynaklar` `sourcesService.list()` destekli hale getirildi; `/kaynak_ekle`, `/kaynak_sil` (admin kontrollü) ve `/kaynak_test` (herkese açık, `testingSources` kilitli, 4096 altı güvenli kırpmalı) eklendi.
- `src/bot/createBot.js` ve `src/index.js`: `sourcesService` ve `checkAdmin` bağlantısı yapıldı; açılışta `await sourcesService.ensureInitialized()` çağrılıyor ve `sourcesService` verildiğinde `/kaynak_ekle`, `/kaynak_sil`, `/kaynak_test` kaydediliyor.
- Birim testler eklendi/güncellendi: `tests/sourcesService.test.js` (7 test), `tests/auth.test.js` (`isGroupAdmin`, +5 test), `tests/commands.test.js` (10 test). `npm test` → 134/134 geçti (`fail 0`).
- Dokümanlar güncellendi: `docs/decisions.md` (ADR-009 durumu + ADR-018, ADR-019, ADR-020), `docs/spec.md`, `README.md`, `docs/state.md`.

**Dikkat**
- `src/content/` klasörüne dokunulmadı; yeni npm paketi eklenmedi; push/PR yapılmadı.
- Windows WhatsApp Desktop istemcisinde `api.whatsapp.com/send` üzerinden emoji ve satır sonu davranışının canlı olarak test edilmesi gerekiyor (ADR-018, `docs/state.md`).
- `data/sources.json` yalnızca ilk açılış seed'i olarak kullanılır; çalışan ortamın aktif kaynak dosyası `storage/sources.json` yolundadır (ADR-020).

**Sıradaki:** Kullanıcının canlı testleri (Windows WhatsApp Desktop emoji testi, `/kaynak_ekle`/`/kaynak_sil`/`/kaynak_test`, rate limit, F0/F2b–F5), `docker compose up -d --build` ve PR açma (F7).

---

## 2026-12-20 — Türkçe kategori takma adları, /yardim komutu ve Telegram menüsü

**Ne yapıldı**
- `src/services/sourcesService.js`: Türkçe büyük/küçük harf ve diakritik uyumlu `normalizeCategory(input)` yardımcısı eklendi (`ai`/`yz`/`yapayzeka`/`yapay-zeka`/`yapay_zeka` → `ai`, `dev`/`yazilim`/`gelistirme` → `dev`, `gaming`/`oyun` → `gaming`, `career`/`kariyer` → `career`). `add()` geçersiz kategoride açıklayıcı Türkçe hata fırlatıyor ve `sources.json`'a her zaman canonical kodu yazıyor.
- `src/bot/commands.js`: Telegram `setMyCommands` biçiminde `BOT_COMMANDS` sabit dizisi ve `/yardim` (`/help`) için `handleYardim` eklendi; `handleKaynaklar` kategori başlıkları `Etiket (kod)` biçimine güncellendi; `handleKaynakEkle` kullanım metni Türkçe etiket ve takma ad bilgisini gösterecek şekilde genişletildi.
- `src/bot/createBot.js` ve `src/index.js`: `/yardim` ve `/help` komutları bağlandı; açılışta `onStart` içinde `bot.api.setMyCommands(BOT_COMMANDS)` çağrılıyor (hata olursa `set_my_commands_failed` uyarısıyla loglanır, açılışı engellemez).
- Testler (`tests/sourcesService.test.js`, `tests/commands.test.js`, `tests/scheduler.test.js`) ve dokümanlar (`README.md`, `docs/spec.md`) güncellendi. `npm test` → 141/141 geçti (`fail 0`).

**Dikkat**
- `src/content/` klasörüne dokunulmadı; yeni npm paketi eklenmedi; push/PR yapılmadı.
- Kişi A'nın `VALID_CATEGORIES` sözleşmesi korundu; `sources.json`'a yalnızca `ai|dev|gaming|career` yazılır.

**Sıradaki:** Kullanıcının canlı testleri (Telegram komut menüsü, `/yardim`, Türkçe kategori adlarıyla `/kaynak_ekle`, Windows WhatsApp Desktop emoji testi) ve F7.

---

## 2026-12-20 — Genel kod incelemesi düzeltmeleri

**Ne yapıldı**
- `src/services/logger.js`, `src/bot/commands.js`, `src/channels/emailChannel.js`: Ortak `redactSecrets(text)` yardımcısı eklendi (`Bearer`, `xkeysib-`, `AIza`, Telegram bot token, URL sorgu parametreleri ve `api_key`/`token`/`secret`/`password`/`authorization` alanları; `Bearer` başlığı `Bearer [REDACTED]` biçimini korur). `serializeValue` içine `WeakSet` ile döngüsel referans koruması (`'[Circular]'`), string maskeleme ve `err.cause` (`{ name, message, code, status }`) serileştirmesi eklendi.
- `src/services/draftService.js`: Tüm `storage.finishRun` çağrıları `safeFinishRun` üzerinden double-fault korumalı hale getirildi; cron `attempt: 2` öncesinde `hasMorningRun` kontrolü eklendi (`cron_retry_skipped_already_sent`); `countManualRunsForDay` çağrısına `timezone` iletildi.
- `src/scheduler.js`: `channels.broadcast` sonucu incelenip reddedilen kanallar loglanıyor (Telegram etkin ve reddedildiyse `false` döner); `startup` + `BUSY` durumunda gruba kafa karıştırıcı hata göndermek yerine uyarı loglanıp `false` dönülüyor (`runCatchUpIfNeeded`, `runScheduled` sonucunu döndürür).
- `src/channels/telegramChannel.js`, `src/bot/callbacks.js`, `src/bot/commands.js`: `send` içinde `sent?.chat?.id ?? chatId` kullanılıyor; `replaceWithDraft` önce `editMessage`, sonra `attachMessage` çağırıyor; `rw`/`nx` akışında `setStatus(key, 'replaced')` yalnızca `replaceWithDraft` başarılı olduktan sonra çalışıyor (hata veya eksik mesajda `send` fallback); `rw`/`nx` sürerken eski taslak `shared`/`closed` olmuşsa veya aynı gün başka bir `shared` taslak varsa (`storage.hasSharedForDay`) yeni taslak `closed` yapılıp `"ℹ️ Bugünün haberi paylaşıldı."` notu gönderiliyor (ADR-014); `handleTaslak` `replaceWithDraft` hatasında `send` fallback (ardından hata düzenleme) yapıyor.
- `src/config/index.js`, `src/channels/index.js`, `src/index.js`: `DB_PATH=':memory:'` desteği (varsayılan `sourcesPath`: `./storage/sources.json`, `mkdirSync` atlama); `channels.telegram.enabled: false` desteği (`createChannels` `telegram: null` kabul eder); `buildConfig` içine `schedule` (`cron.validate`), `timezone`, `morningStart`/`catchUpUntil` (`HH:MM` ve `morningStart < catchUpUntil`) ve `slowNoticeMs`/`hardTimeoutMs`/`retryDelayMs` (`> 0`) doğrulamaları eklendi; kapanış sırası `scheduler.stop()` → `await bot.stop()` → `await draftService.waitForActive(10000)` → `finally { storage.close(); process.exit(0); }` olarak güncellendi.
- `src/bot/commands.js`: `/kaynaklar` çıktısı `4000` karakterlik parçalara bölünerek gönderiliyor.
- `src/services/errors.js`: `429` tespiti daraltılarak `'article 14290'` / `'line 429'` gibi yanlış pozitifler önlendi; `NO_FEEDS` mesajı tetikleyiciden bağımsız hale getirildi.
- `src/services/botStorage.js`: `hasSharedForDay(day)` eklendi ve `lastManualRun()` sorgusuna `AND status != 'interrupted'` koşulu konuldu.
- `src/services/sourcesService.js`: Atomik `rename` için Windows `EPERM`/`EBUSY` 3 denemelik backoff (`30/60/120 ms`) eklendi; kaynak adındaki ardışık boşluk/satır sonları tek boşluğa indirildi.
- `src/services/render.js`, `src/bot/commands.js`: `isSafeHttpUrl` eklendi; `renderTelegramHtml`, `renderEmail` ve `/kaynaklar` yalnızca `http:`/`https:` URL'leri için `<a>` üretiyor.
- `compose.yaml` (`stop_grace_period: 15s`), `package.json` (`description`) ve `docs/state.md` (Kişi A'ya `src/content/index.js:113-114` bağlantı sızıntısı ile `rssCollector.js:90` / `extractor.js:87` boyut sınırı notları) güncellendi.
- Tüm düzeltmeler için birim testler eklendi/güncellendi.

**Dikkat**
- `src/content/` klasörüne ve `data/sources.json` dosyasına dokunulmadı; yeni npm paketi eklenmedi; push/PR yapılmadı.
- ADR-014 eşzamanlı paylaşım davranışı gereği `tests/callbacks.test.js` içindeki eşzamanlı `ok`/`rw` testi güncellendi.

**Sıradaki:** Kullanıcının canlı testleri ve F7.
