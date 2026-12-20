# Mimari — Dağıtım katmanı

## 1. Klasör yapısı (hedef)

```
src/
├── content/                 # Kişi A — DOKUNMA
│   └── index.js             # generateDraft, markDraftAsSent
├── config/
│   └── index.js             # config.json + .env okur, doğrular, tek nesne döner
├── services/
│   ├── botStorage.js        # B'nin SQLite tabloları: drafts, runs
│   ├── draftService.js      # generateDraft'ı sarar: mutex, ara durum/sert sınır, tekrar, metrik, runs kaydı
│   ├── errors.js            # classifyError: A'nın/SDK'nın hatası → kod, kullanıcı mesajı, geçici mi
│   ├── render.js            # Telegram HTML, wa.me linki, e-posta gövdesi (saf fonksiyonlar)
│   ├── notifier.js          # gruba hata/uyarı mesajı gönderir
│   └── logger.js            # tek satır JSON log
├── channels/
│   ├── index.js             # config'e göre etkin kanalları kurar; broadcast() yalnızca cron/startup için
│   ├── telegramChannel.js   # send(draft) → mesaj + klavye
│   └── emailChannel.js      # send(draft) → Brevo / SMTP
├── bot/
│   ├── createBot.js         # grammY Bot örneği, middleware sırası
│   ├── auth.js              # chatId yetki middleware'i
│   ├── keyboard.js          # inline klavye üretimi
│   ├── commands.js          # /taslak /kaynaklar /durum /id
│   └── callbacks.js         # rw / next / done
├── scheduler.js             # node-cron + açılış telafisi (ADR-013)
└── index.js                 # giriş: config → storage → bot → kanallar → cron → graceful shutdown

tests/
├── (A'nın testleri)
├── render.test.js
├── botStorage.test.js
├── draftService.test.js
├── errors.test.js
├── auth.test.js
└── callbacks.test.js

config.json                  # gizli olmayan ayarlar (repoda; örnek değerlerle)
config.example.json          # config.json gitignore'a alınırsa bunun yerine
Dockerfile
compose.yaml
```

## 2. Veri akışı

```
cron 09:00 ─┐
/taslak ────┼─► draftService.run({ trigger }) ──► generateDraft()  (Kişi A)
butonlar ───┘        │  mutex + timeout                │
                     │                                 ▼
                     │                            Draft (id = sha256)
                     ▼
              botStorage.saveDraft(draft) → kısa sayısal key (drafts.key)
                     │
                     ▼
              trigger cron/startup ?  ── evet ─► channels.broadcast(draft)  (Telegram + e-posta)
                     │
                    hayır ─► yalnızca telegramChannel   (ADR-012)
```

Callback akışı:

```
callback "rw:42" ─► auth ─► answerCallbackQuery("Yeniden yazılıyor…")
                  ─► lock(key 42) ─► draftService.run({ trigger:'button', sameItemId: drafts[42].draft_id })
                  ─► yeni Draft → saveDraft (yeni key 43, parent 42) → editMessageText(aynı mesaj, yeni klavye)
```

## 3. SQLite — B'nin tabloları

A'nın tabloları (`seen_items`, `cached_items`) aynı dosyada durur. B kendi tablolarını **ayrı bir bağlantıyla** aynı dosyada açar (ADR-005). B, A'nın tablolarına yazmaz; yalnızca `markDraftAsSent` üzerinden dolaylı olarak yazar.

```sql
CREATE TABLE IF NOT EXISTS drafts (
  key          INTEGER PRIMARY KEY AUTOINCREMENT,  -- callback_data'da kullanılan kısa id
  draft_id     TEXT NOT NULL,                      -- A'nın sha256 id'si
  parent_key   INTEGER,                            -- yeniden yaz / başka haber zinciri
  draft_json   TEXT NOT NULL,                      -- Draft nesnesinin tamamı
  chat_id      TEXT,
  message_id   INTEGER,
  status       TEXT NOT NULL DEFAULT 'pending',    -- pending | replaced | shared | closed | late
  day          TEXT NOT NULL,                      -- yerel gün YYYY-MM-DD (Europe/Istanbul), ADR-014
  trigger      TEXT NOT NULL,                      -- cron | startup | command | button
  shared_by    TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_drafts_message ON drafts (chat_id, message_id);
CREATE INDEX IF NOT EXISTS idx_drafts_day ON drafts (day, status);

CREATE TABLE IF NOT EXISTS runs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger       TEXT NOT NULL,                     -- cron | startup | command | button
  attempt       INTEGER NOT NULL DEFAULT 1,        -- ADR-013 tekrarında 2
  started_at    TEXT NOT NULL,
  finished_at   TEXT,
  status        TEXT NOT NULL,                     -- running | ok | error | interrupted (ADR-015)
  draft_id      TEXT,
  source        TEXT,
  total_tokens  INTEGER,
  error_code    TEXT,                              -- errors.js kodu
  error         TEXT                               -- ham hata metni (yalnızca log/durum için)
);
```

## 4. Mesaj yapısı (Telegram, `parse_mode: 'HTML'`)

```html
🤖 <b>Başlık</b>
Özet cümlesi.
🔗 Detaylı bilgi için: <a href="URL">kaynak adı</a>
💬 Soru?

📋 <i>Kopyalanacak metin:</i>
<pre>🤖 *Başlık*
Özet cümlesi.
🔗 Detaylı bilgi için: https://…
💬 Soru?</pre>
```

- Önizleme, `draft` alanlarından **ayrı** üretilir (`title`, `summary`, `url`, `question`, `CATEGORY_EMOJI[category]`). `draft.text` üzerinde regex ile dönüşüm yapılmaz.
- `<pre>` içine `draft.text` konur. WhatsApp'ın `*kalın*` biçimi korunur, kullanıcı aynen kopyalar.
- HTML'e giren **her** metin escape edilir: `&` → `&amp;`, `<` → `&lt;`, `>` → `&gt;`. `href` içindeki `"` için `&quot;`.
- Toplam uzunluk ~1400 karakter civarı. Telegram'ın 4096 sınırının altında.
- Paylaşıldıktan sonra mesajın sonuna `\n\n✅ <b>Ad</b> tarafından WhatsApp'a paylaşıldı · HH:MM` eklenir ve klavye kaldırılır.
- Aynı günün diğer bekleyen taslaklarına `\n\nℹ️ Bugünün haberi paylaşıldı.` eklenir, klavyeleri kaldırılır (ADR-014).
- Önizlemedeki link kartı kapalı (`link_preview_options: { is_disabled: true }`). Mesaj kısa kalır; kaynağa göz atmak için link zaten var.

### Klavye

```
[ 📲 WhatsApp'ta paylaş ]            ← url: https://wa.me/?text=...
[ ✍️ Yeniden yaz ] [ 🔄 Başka haber ]  ← callback: rw:<key>, nx:<key>
[ ✅ Paylaşıldı ]                     ← callback: ok:<key>
```

`callback_data` en fazla 64 byte olabilir. A'nın id'si tek başına 64 karakter olduğu için callback'te **kullanılamaz**. Bunun yerine `drafts.key` kullanılır (ADR-003).

## 5. draftService

```js
/**
 * @param {{ trigger: 'cron'|'startup'|'command'|'button',
 *           sameItemId?: string, excludeIds?: string[],
 *           onSlow?: () => void }} opts
 * @returns {Promise<{ draft: Draft, key: number }>}
 */
```

- **Mutex (ADR-006):** Aynı anda tek üretim. Komut/buton ikinci istek gelirse beklemez, `BusyError` fırlatır: "Şu an başka bir taslak hazırlanıyor, birazdan tekrar dene." Kilit `finally` içinde açılır.
- **Ara durum ve sert sınır (ADR-011):** 45 sn'de `onSlow()` çağrılır (çağıran taraf mesajı "⏳ Hâlâ hazırlanıyor…" yapar). 3 dk'da `HardTimeoutError`. Bu durumda kilit açılır ama arka plandaki çağrı izlenmeye devam eder. Sonuç gelirse `drafts` tablosuna `late` olarak yazılır ve gruba "Geç gelen taslak" olarak gönderilir.
- **Tekrar (ADR-013):** Yalnızca `trigger === 'cron'` ve hata `transient` (ya da `BusyError`) ise 2 dk sonra bir kez. `runs.attempt = 2`.
- **Hata sınıflandırma (ADR-016):** Her hata `classifyError` fonksiyonundan geçer. Gruba `userMessage` gider, loga ve `runs.error` alanına ham metin yazılır.
- `onMetrics` ile token ve kaynak bilgisi `runs` tablosuna ve loga yazılır.
- Test edilebilirlik için bağımlılıklar parametre olarak verilir: `createDraftService({ storage, generate = generateDraft, clock, timers })`. Testlerde sahte saat kullanılır, gerçek 45 sn beklenmez.

## 6. Hata yönetimi

| Katman | Ne olur |
|---|---|
| `generateDraft` hatası | `runs.status='error'`, gruba "⚠️ Taslak üretilemedi: …", süreç devam eder |
| Telegram API hatası (gönderim) | Loglanır; e-posta açıksa ona yine gider |
| Callback sırasında hata | `answerCallbackQuery` ile kısa uyarı, mesaj bozulmaz |
| `bot.catch` | grammY'nin global hata yakalayıcısı; loglar, süreç devam eder |
| `unhandledRejection` / `uncaughtException` | Loglanır. `uncaughtException` sonrası çıkılır (Docker `restart: unless-stopped` yeniden başlatır) |
| SIGTERM / SIGINT | Süren üretim varsa en fazla 10 sn beklenir; `bot.stop()`, cron durdurulur, storage kapatılır (ADR-015) |
| Açılış | `runs` içindeki `running` kayıtlar `interrupted` yapılır; telafi kontrolü (ADR-013) |

## 7. Config

`config.json` (gizli değil):

```json
{
  "schedule": "0 9 * * *",
  "timezone": "Europe/Istanbul",
  "slowNoticeMs": 45000,
  "hardTimeoutMs": 180000,
  "catchUpUntil": "12:00",
  "retryDelayMs": 120000,
  "channels": {
    "telegram": { "enabled": true },
    "email": { "enabled": false, "to": [], "from": "" }
  }
}
```

`.env` (gizli):

```
GEMINI_API_KEY=
GEMINI_MODEL=gemini-2.5-flash
LLM_PROVIDER=gemini
DB_PATH=./storage/haber-botu.sqlite
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=          # grubun ID'si (-100…); boşsa bot yalnızca /id modunda açılır (ADR-010)
BREVO_API_KEY=             # e-posta Brevo ile gidecekse
NODE_ENV=development
```

Config modülü açılışta doğrulama yapar. Eksik zorunlu değer (`TELEGRAM_BOT_TOKEN`) varsa anlaşılır bir hata ile çıkar. `TELEGRAM_CHAT_ID` boşsa bot yalnızca `/id` modunda çalışır. `SCHEDULE_OVERRIDE` env değişkeni, geliştirmede `schedule` değerini ezer.

## 8. Docker

- İmaj: `node:24-bookworm-slim` (ADR-007).
- `npm ci --omit=dev`. `better-sqlite3` prebuilt binary bulamazsa build aşamasına `python3 make g++` eklenir (multi-stage).
- `DB_PATH=/app/storage/haber-botu.sqlite`. Volume **`/app/storage`** klasörüne bağlanır, `/app/data` klasörüne değil. `data/sources.json` imajın içinde kalır (ADR-009).
- `TZ=Europe/Istanbul` (loglardaki saatler için; cron zaten `timezone` seçeneğini kullanır).
- `restart: unless-stopped`, `env_file: .env`.
- Bot long polling kullandığı için port açılmaz.
