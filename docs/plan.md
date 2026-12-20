# Geliştirme planı — Kişi B

Her faz tek bir ajan oturumunda bitecek büyüklükte. Bir fazı bitirmeden sonrakine geçme. Her fazın sonunda: `npm test` geçer, `docs/state.md` ve `docs/log.md` güncellenir, commit atılır.

Zaman hedefi: Cumartesi sabah F0–F1, Cumartesi öğleden sonra F2a–F3, Pazar sabah F4–F5, Pazar öğlen F6, Pazar akşamı F7.

---

## F0 — Hazırlık ve iskelet

**Amaç:** Bot ayağa kalkıyor, gruptan `/id` ile chat ID alınabiliyor.

Görevler:
- [ ] `main`'den `feature/haber-botu-dagitim` dalını aç.
- [ ] `npm i grammy node-cron`.
- [ ] `package.json` scriptleri: `"start": "node --env-file-if-exists=.env src/index.js"`, `"dev": "node --watch --env-file-if-exists=.env src/index.js"`.
- [ ] `config.json` (mimari §7'deki varsayılanlarla; chatId **yok**, ADR-010) ve `src/config/index.js`: dosyayı oku, env ile birleştir, doğrula, dondurulmuş nesne dön.
- [ ] `.env.example` dosyasına B'nin değişkenlerini ekle (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `BREVO_API_KEY`, `NODE_ENV`, `DB_PATH=./storage/haber-botu.sqlite`). A'nın satırlarını koru.
- [ ] `.gitignore` dosyasına `storage/` ekle.
- [ ] `src/services/logger.js`: `log.info/warn/error(event, fields)` → tek satır JSON.
- [ ] `src/bot/createBot.js` + `src/index.js`: bot başlar, `/id` komutu sohbet ID'sini döner. SIGINT/SIGTERM'de düzgün kapanır.

**Bitti kriteri:** `npm run dev` → test grubunda `/id` yazınca bot `-100…` ile başlayan ID'yi yanıtlıyor. ID `.env` içindeki `TELEGRAM_CHAT_ID`'ye yazılır. `TELEGRAM_CHAT_ID` doluyken başka bir sohbetten `/id` yanıtsız kalıyor (production'da).

**Manuel ön adım (insan):** BotFather'dan test botu aç, token'ı `.env`'e yaz. Test grubunu kur, botu ekle. Grubu supergroup yap (ID sonradan değişmesin). Gemini anahtarını AI Studio'dan al.

---

## F1 — Render ve bot storage (saf mantık, Telegram'sız)

**Amaç:** Mesaj içeriği ve durum katmanı testlerle hazır.

Görevler:
- [ ] `src/services/render.js`:
  - `escapeHtml(str)`
  - `renderTelegramHtml(draft, { sharedBy?, sharedAt? })` → mimari §4'teki yapı
  - `buildWhatsAppLink(text)` → `https://wa.me/?text=` + `encodeURIComponent(text)`
  - `renderEmail(draft)` → `{ subject, text, html }`
- [ ] `src/services/botStorage.js`: mimari §3'teki tablolar. `saveDraft`, `getDraft(key)`, `attachMessage(key, chatId, messageId)`, `setStatus(key, status, sharedBy?)`, `pendingForDay(day)`, `startRun`, `finishRun`, `lastRun()`, `hasMorningRun(day)`, `markInterruptedRuns()`.
- [ ] `src/services/errors.js`: `classifyError` ve spec §2'deki tablo. Test: tablodaki her satır için bir örnek hata.
- [ ] Testler: `tests/render.test.js`, `tests/botStorage.test.js` (`:memory:` veritabanı), `tests/errors.test.js`.
  - `<`, `&`, `>` içeren başlık doğru escape ediliyor.
  - `buildWhatsAppLink` emoji (🤖), Türkçe karakter (ğüşıöç) ve `\n` içeren metni bozmadan encode ediyor; `decodeURIComponent` ile geri dönünce aynı metin çıkıyor.
  - A'nın gerçek `formatDraftText` çıktısıyla üretilmiş örnek bir taslak render edilince 4096 karakteri aşmıyor.

**Bitti kriteri:** `npm test` geçiyor (A'nın 17 testi + yeniler).

---

## F2a — draftService ve kanallar (Telegram'a dokunmadan test edilebilir)

**Amaç:** Üretim mantığı ve kanal yönlendirmesi testlerle hazır.

Görevler:
- [ ] `src/services/draftService.js` (mimari §5): mutex, 45 sn `onSlow`, 3 dk sert sınır ve geç sonucun `late` olarak teslimi, cron için tek tekrar, `classifyError`, `onMetrics` → `runs` + log.
  ```js
  createDraftService({ storage, generate = generateDraft, clock, timers, config })
  ```
- [ ] `src/channels/index.js`: `broadcast(draft)` (Telegram + açıksa e-posta, `Promise.allSettled`) ve `telegramOnly(draft)`. Yönlendirme ADR-012'deki tabloya göre.
- [ ] `src/services/notifier.js`: `notifyError(classified)` → gruba kısa uyarı (Telegram göndericisi enjekte edilir).
- [ ] Testler: `draftService.test.js` (sahte `generate` ve sahte saat): ikinci istek `BUSY`; 45 sn'de `onSlow`; 3 dk'da `TIMEOUT` ve ardından geç sonucun `late` kaydı; cron + geçici hata → tek tekrar; kalıcı hata → tekrar yok; `runs` kayıtları doğru.

**Bitti kriteri:** `npm test` geçiyor. Telegram token'ı olmadan bütün senaryolar testte koşuyor.

---

## F2b — Telegram kanalı, yetki ve `/taslak`

**Amaç:** `/taslak` gerçek bir taslağı gruba düşürüyor.

Görevler:
- [ ] `src/bot/auth.js`: `ctx.chat?.id` `TELEGRAM_CHAT_ID` değilse `next()` çağırma. İstisna: `/id`, yalnızca `TELEGRAM_CHAT_ID` boşsa ya da `NODE_ENV !== 'production'` ise.
- [ ] `src/bot/keyboard.js`: mimari §4'teki klavye (`InlineKeyboard`).
- [ ] `src/channels/telegramChannel.js`: `send(draft, { key })`, `update(key, draft)`, `markShared(key, user)`, `close(key)` (ADR-014 notu). Link önizlemesi kapalı.
- [ ] `/taslak`: önce "⏳ Taslak hazırlanıyor…" yer tutucusu, `onSlow`'da "⏳ Hâlâ hazırlanıyor…", sonuç gelince **aynı mesaj** taslağa dönüşür. Hata olursa yer tutucu kullanıcı mesajıyla güncellenir.
- [ ] Testler: `auth.test.js` (yanlış chat → handler çağrılmıyor; `/id` istisnası).

**Bitti kriteri:** Test grubunda `/taslak` → çoğunlukla 60 saniye içinde önizleme + `<pre>` + 4 buton. Başka bir sohbetten `/taslak` → yanıt yok. Gerçek süreleri `docs/log.md` dosyasına not et.

---

## F3 — Callback'ler

**Amaç:** Dört butonun hepsi çalışıyor.

Görevler:
- [ ] `src/bot/callbacks.js`: `bot.callbackQuery(/^(rw|nx|ok):(\d+)$/, …)`.
- [ ] Her callback'te önce `answerCallbackQuery` (anında): "✍️ Yeniden yazılıyor…" / "🔄 Başka haber aranıyor…".
- [ ] Kayıt yoksa ya da `status !== 'pending'` ise: "Bu taslak artık geçerli değil."
- [ ] `rw`: `draftService.run({ trigger:'button', sameItemId: draft.id })` → yeni kayıt (`parent_key`), eski kayıt `replaced`, aynı mesaj `editMessageText` ile güncellenir.
- [ ] `nx`: zincirdeki tüm `draft_id`'ler `excludeIds` olarak verilir, gerisi `rw` ile aynı.
- [ ] `ok`: `status='shared'`, `shared_by` = `ctx.from` adı (yoksa username), `markDraftAsSent(draft)`, mesaja "✅ … tarafından paylaşıldı" eklenir, klavye kaldırılır. Aynı günün diğer `pending` taslakları `closed` olur, klavyeleri kalkar, "ℹ️ Bugünün haberi paylaşıldı." notu eklenir (ADR-014).
- [ ] Butonlarda yavaş üretim: `answerCallbackQuery` hemen; `onSlow`'da mesajın altına "⏳ Hâlâ hazırlanıyor…" eklenir; sonuç gelince mesaj güncellenir.
- [ ] Hatalar `classifyError` üzerinden yanıtlanır (`CACHE_MISS` → "Bu haber artık önbellekte yok, Başka haber'i deneyin.").
- [ ] Telegram "message is not modified" hatası yutulur (aynı içerikle edit denemesi).
- [ ] Testler: `callbacks.test.js` (sahte ctx ve sahte servislerle; geçersiz key, paylaşılmış taslak, mutex meşgul).

**Bitti kriteri:** Test grubunda: Yeniden yaz → aynı haber, farklı metin. Başka haber → farklı haber. Paylaşıldı → butonlar kalkıyor, ikinci tıklama işe yaramıyor, aynı günün diğer taslağı kapanıyor. Telefonda WhatsApp butonu, en uzun örnek taslakla bile mesajı hazır yazılmış açıyor.

---

## F4 — Zamanlama, `/durum`, `/kaynaklar`, hata bildirimi

Görevler:
- [ ] `src/scheduler.js`: `config.schedule` ve `config.timezone` ile `node-cron`. Tetiklenince `draftService.run({ trigger:'cron' })` → `channels.broadcast`. Tek tekrar draftService içinde (ADR-013).
- [ ] Açılış: `markInterruptedRuns()` (ADR-015), ardından telafi kontrolü: yerel saat `09:00 ≤ şimdi < catchUpUntil` ve `!hasMorningRun(bugün)` → `trigger:'startup'` ile üret ve broadcast et.
- [ ] Kapanış: süren üretim varsa en fazla 10 sn bekle.
- [ ] `/durum`: son çalışma zamanı, tetikleyici, sonuç, kaynak, token, son hata (varsa). Bir sonraki planlı çalışma saati.
- [ ] `/kaynaklar`: A'nın `loadSources` fonksiyonundan (export edilmiş: `src/content/rssCollector.js`) kategori bazında liste.
- [ ] `bot.catch`, `process.on('unhandledRejection')`, `process.on('uncaughtException')`.
- [ ] Geliştirme kolaylığı: `config.schedule`'ı env ile ezilebilir yap (`SCHEDULE_OVERRIDE="*/2 * * * *"`) ki cron'u beklemeden dene.

**Bitti kriteri:** `SCHEDULE_OVERRIDE` ile 2 dakikada bir taslak geliyor. `GEMINI_API_KEY` bilerek bozulunca bot çökmüyor, gruba `NO_API_KEY` mesajı geliyor, tekrar denenmiyor, `/durum` hatayı gösteriyor. Bot 09:00–12:00 arasında yeniden başlatılınca (bugün taslak yoksa) telafi taslağı geliyor, varsa gelmiyor.

---

## F5 — E-posta kanalı

Görevler:
- [ ] `src/channels/emailChannel.js`: `BREVO_API_KEY` varsa Brevo HTTP API (`fetch`), yoksa `SMTP_*` env değişkenleriyle `nodemailer`. **Önce birini seç**, ikisini birden yapma. Tercih: Brevo (ana repoda örneği var, ek paket yok).
- [ ] `renderEmail` çıktısını kullan.
- [ ] `config.channels.email.enabled=false` iken kanal hiç kurulmaz.
- [ ] Yalnızca `broadcast` yolunda (cron/startup) çağrılır; `/taslak` ve butonlar e-postaya gitmez (ADR-012).
- [ ] Test: Brevo'ya giden istek gövdesi sahte `fetch` ile kontrol edilir.

**Bitti kriteri:** `enabled:true` → taslak hem Telegram'a hem e-postaya geliyor. `enabled:false` → sadece Telegram.

---

## F6 — Docker, compose, README

Görevler:
- [ ] `Dockerfile` (ADR-007): `node:24-bookworm-slim`, `npm ci --omit=dev`, `USER node`, `CMD ["node","src/index.js"]`.
- [ ] `.dockerignore`: `node_modules`, `.env`, `storage`, `.git`, `*.pdf`, `samples`.
- [ ] `compose.yaml`: `env_file: .env`, `environment: DB_PATH=/app/storage/haber-botu.sqlite, TZ=Europe/Istanbul, NODE_ENV=production`, `volumes: ./storage:/app/storage`, `restart: unless-stopped`, log rotasyonu (`max-size: 10m`).
- [ ] `./storage` klasörünün container içindeki `node` kullanıcısı tarafından yazılabilir olduğundan emin ol.
- [ ] `README.md`: ne yapar, mimari özeti (A ve B), local kurulum, `.env` ve `config.json` açıklaması, kaynak ekleme, test botu ve grubu kurma, Docker ile çalıştırma, sunucuya kurulum, sık sorunlar (409 Conflict, kota, chatId). Güvenlik adımı: bot gruba eklendikten sonra BotFather → Bot Settings → **Allow Groups: kapalı**. A'nın `KULLANIM_KILAVUZU.md` dosyasına link ver, içeriği kopyalama.

**Bitti kriteri:** `docker compose up -d --build` → bot çalışıyor. `docker compose restart` sonrası `/durum` eski çalışmaları hâlâ gösteriyor.

---

## F7 — Uçtan uca deneme ve teslim

- [ ] `spec.md` §4 kabul kriterlerini tek tek dene, sonuçları `state.md` içine işaretle.
- [ ] Rastgele 5 taslakta özetteki sayıları kaynak sayfada elle kontrol et.
- [ ] A ile birlikte local'de dene, sonra `main`'e PR aç (A review eder; özellikle yetki ve token yönetimi).
- [ ] Sunucuya kur: prod bot token'ı, gerçek grup ID'si. Deneme dönemi başlar.

---

## Ajan için oturum başlatma promptu

```
AGENTS.md dosyasını oku, sonra docs/state.md ve docs/plan.md içindeki <FAZ> bölümünü oku.
Sadece <FAZ> kapsamındaki görevleri yap. src/content/ klasörüne dokunma.
Başlamadan önce yapacaklarını 5-6 maddede özetle ve onayımı bekle.
Bitince npm test çalıştır, docs/state.md ve docs/log.md dosyalarını güncelle.
```
