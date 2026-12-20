# Durum

**Son güncelleme:** 2026-12-20
**Çalışma dalı:** `feature/haber-botu-dagitim` (açıldı)
**Sıradaki faz:** F7 — Uçtan uca deneme ve teslim
**Akış şeması (Whiteboard):** https://claude.ai/artifact/GJ6yt8EkBAET1asFAvTEsm

## Repo

- Kişi A'nın reposu: https://github.com/toprakkilic/gdghaberbotu (`main`, commit `1540f4c` "init" — 18 Aralık 2026'da incelendi).
- Kişi B'nin dalı: `feature/haber-botu-dagitim` (açıldı, yerel klon: `C:\Users\alihe\gdghaberbotu`).
- Yazma erişimi / fork durumu: **karar verildi** — kullanıcının fork'undan A'nın `main`'ine PR açılacak.
- Not: `README.md` F6'da yazıldı.

## Mevcut durum

### Kişi A — içerik hattı: tamamlandı (`main`, commit `1540f4c init`)
- `generateDraft` sözleşmeye uygun: `excludeIds`, `sameItemId`, `onMetrics` (token dahil) var.
- `markDraftAsSent` yardımcı fonksiyonu var.
- 17 birim testi geçiyor (`npm test`, API anahtarı gerekmez).
- `KULLANIM_KILAVUZU.md` mevcut. Entegrasyon örneği §2.E'de.
- Eksik: `samples/` klasörü repoda yok (10 örnek taslak kabul kriteri). Script hazır: `npm run generate-samples`.
- Not: A'nın işi feature dalında değil, doğrudan `main`'de. B'nin dalı `main`'den açıldığında A'nın kodu zaten içinde olacak; mock'a gerek yok.

### Kişi B — dağıtım: başlamadı

| Faz | Durum |
|---|---|
| F0 Hazırlık ve iskelet | 🟡 Kod ve testler tamam; canlı `/id` testi kullanıcıda |
| F1 Render ve bot storage | ✅ |
| F2a draftService ve kanallar | ✅ |
| F2b Telegram kanalı, yetki, /taslak | 🟡 Kod ve testler tamam; canlı /taslak testi kullanıcıda |
| F3 Callback'ler | 🟡 Kod ve testler tamam; canlı buton ve wa.me testi kullanıcıda |
| F4 Zamanlama, /durum, hata bildirimi | 🟡 Kod ve testler tamam; SCHEDULE_OVERRIDE ve hata testi kullanıcıda |
| F5 E-posta kanalı | 🟡 Kod ve testler tamam; canlı Brevo testi kullanıcıda |
| F6 Docker, compose, README | 🟡 `docker build` ve `better-sqlite3` smoke testi geçti; `compose up` doğrulaması kullanıcıda |
| F7 Uçtan uca deneme ve teslim | ⬜ |

## Hazır olanlar / kararlaşanlar

- Telegram test grubunu Kişi B kendisi kuracak (test botu ayrı token).
- Gemini: şimdilik kişisel ücretsiz anahtar. Hangi ortak hesaptan alınacağı sonra netleşecek.
- Sunucu erişimi Kişi B'ye verilecek.

## 2026-12-19 mimari review'unda alınan kararlar

- Yavaş üretimde sonuç çöpe atılmaz: 45 sn ara durum, 3 dk sert sınır, geç sonuç yine teslim (ADR-011).
- E-posta yalnızca sabah taslağını alır (ADR-012).
- Kaçırılan sabah 12:00'ye kadar telafi edilir; cron geçici hatada 1 kez tekrar dener (ADR-013).
- Bir taslak paylaşılınca aynı günün diğer bekleyenleri kapanır (ADR-014).
- chatId yalnızca env'de (ADR-010 güncellendi); yarım kalan çalışmalar açılışta işaretlenir (ADR-015); hata mesajları eşleme tablosundan (ADR-016).
- F2 ikiye bölündü: F2a (servis, testle) ve F2b (Telegram).

## 2026-12-20 iyileştirmeleri (ADR-018…020)

- **ADR-018 (`8abdcf6`):** WhatsApp paylaşım linki `wa.me` yerine `https://api.whatsapp.com/send?text=...` olarak güncellendi.
- **ADR-019 (`8abdcf6` + `/durum`):** Manuel taslak üretimi için 30 sn cooldown ve günde 15 limit eklendi (`cron`/`startup` muaf; `BUSY`/`RATE_LIMITED` sayılmaz). `/durum` çıktısına `Bugünkü manuel kullanım: X / Y` satırı eklendi.
- **ADR-020:** `storage/sources.json` seed modeli (`createSourcesService`, atomik yazım, promise kuyruğu, canlı RSS doğrulama), `isGroupAdmin` (fail-closed + anonim admin + `TELEGRAM_ADMIN_IDS`) ve Telegram komutları (`/kaynak_ekle`, `/kaynak_sil`, `/kaynak_test`) eklendi; `src/index.js` açılışta `ensureInitialized()` çalıştırıyor.

## Açık sorular

0. **Repo kimin altında ilerleyecek?** — Karar verildi (2026-12-19): (b) Kullanıcının kendi GitHub hesabına fork edilip `feature/haber-botu-dagitim` dalından A'nın `main`'ine PR açılacak.

1. Bot hafta sonları da taslak üretsin mi? — Karar verildi (2026-12-19): Her gün (`0 9 * * *`).
2. E-posta kanalı açılacak mı, açılırsa alıcılar kim? — Karar verildi (2026-12-19): Brevo HTTP API ile kod yazılacak, `config.json`'da varsayılan kapalı (`enabled: false`). Açılırsa alıcılar sonra eklenecek.
3. Gerçek kullanım grubunun ID'si ve prod bot token'ı kimde olacak?
4. Gemini için kalıcı anahtar hangi hesaptan? (Öneri: GDG ortak hesabı.)

## Bekleyen canlı denemeler (kullanıcı)

- F0: BotFather test botu aç, grubu supergroup yap, `.env` doldur, `/id` ile chat ID al.
- F2b: Test grubunda `/taslak` çalıştır (gerçek üretim süresini ölçüp `docs/log.md`'ye ekle), yetkisiz sohbetten `/taslak` ve (production'da) `/id` yanıtsız kaldığını doğrula.
- F3: Test grubunda Yeniden yaz (`rw`), Başka haber (`nx`) ve Paylaşıldı (`ok`) butonlarını dene (ikinci `ok` tıklaması, aynı günün diğer taslağının kapanması). Hem telefonda hem **Windows WhatsApp Desktop** üzerinde en uzun örnek taslakla `api.whatsapp.com/send` butonunun emoji ve satır sonları bozulmadan açıldığını doğrula (ADR-018).
- F4: `SCHEDULE_OVERRIDE="*/2 * * * *"` ile 2 dakikada bir taslak geldiğini doğrula. `GEMINI_API_KEY` bilerek bozulunca botun çökmediğini, gruba `NO_API_KEY` mesajı gittiğini, tekrar denenmediğini ve `/durum` komutunun hatayı (ve manuel kullanım satırını `X / Y`) gösterdiğini kontrol et. 09:00–12:00 arasında yeniden başlatma telafisini (bugünün sabah taslağı yokken üretip, varken atladığını) ve `/kaynaklar` çıktısını canlı dene.
- Kaynak yönetimi ve rate limit: Ardışık `/taslak` denemesinde 30 sn cooldown mesajının geldiğini, normal üyenin `/kaynak_ekle` ve `/kaynak_sil` komutlarında engellendiğini, grup yöneticisinin canlı RSS doğrulamalı kaynak ekleyip silebildiğini ve `/kaynak_test` çıktısının çalıştığını doğrula.
- F5: Brevo'da doğrulanmış gönderen adresi, `BREVO_API_KEY` ve `config.json` içinde `channels.email: { enabled: true, from, to }` ile `SCHEDULE_OVERRIDE` üzerinden sabah/broadcast taslağının hem Telegram'a hem e-postaya geldiğini; `/taslak` ve buton yenilemelerinin e-postaya gitmediğini (ADR-012); `enabled: false` iken yalnızca Telegram'a gittiğini canlı dene.
- F6: `.env` doldurulduktan sonra `docker compose up -d --build` ve `docker compose restart` sonrası `/durum` kalıcılık testi. (`docker build -t gdg-haber-botu .` ve imaj içi `better-sqlite3` smoke testi geçti.)

## Kişi A'ya sorular / notlar

- **`markDraftAsSent(draft)` hatası (`src/content/index.js:303-308`, `src/content/storage.js:99,106-112`):** `ON CONFLICT DO UPDATE` ile `published_at`'ı `null` yapıyor ve orijinal İngilizce RSS başlığının üzerine Türkçe `draft.title` yazıyor. Bu da benzer başlık elemesini (`filter.js:106,150`) zayıflatıyor. B tarafı ADR-017 ile "Paylaşıldı" butonunda bu fonksiyonu çağırmıyor.
- **SQLite bağlantı sızıntısı (`src/content/index.js:113-114`):** `new ContentStorage(options.dbPath)` çağrısı `try/finally` bloğunun dışında yapıldığı için hemen ardından gelen `createLLMProvider()` hata fırlatırsa (ör. `GEMINI_API_KEY` eksikse) SQLite bağlantısı kapatılmadan sızıyor. `storage` kurulumunun `try` içine veya `llm` kurulumunun sonrasına alınması önerilir.
- **`loadSources` ve `response.text()` boyut sınırı (`src/content/rssCollector.js:90`, `src/content/extractor.js:87`):** `sources.json` okuması ve makale HTML gövdesinin `await response.text()` ile belleğe alınması boyut sınırı olmadan yapılıyor; beklenmedik büyük dosya/yanıtlarda bellek baskısını önlemek için üst sınır konulması önerilir.
- **SQLite `busy_timeout` önerisi (`src/content/storage.js:23-24`):** `WAL` açık ama `busy_timeout` ayarlı değil. B kendi bağlantısında `busy_timeout = 5000` ayarlıyor; A'nın bağlantısında da eklenmesi önerilir.
- **Yeniden yazma doğrulama hatası (`src/content/index.js:153`):** `Yeniden yazilan taslak dogrulamadan gecemedi` mesajı `NO_VALID_DRAFT` için `spec.md` §2 tablosuna eklendi (`dogrulamadan gecemedi`).
- `samples/` klasöründeki 10 örnek taslağı üretip commit eder misin? Ekip değerlendirmesi (10'dan 8'i "olduğu gibi paylaşılabilir") buna bağlı.
- Bilgi: "Başka haber" ile geçilen taslaklar da `seen_items`'a yazılıyor (ADR-008). Şimdilik böyle kalıyor; deneme döneminde aday havuzu daralırsa konuşalım.

## Bilinen riskler

- `generateDraft` en kötü durumda 60 saniyeyi aşabilir → `/taslak` kriteri. ADR-011 ile ara durum gösteriliyor ve sonuç kaybolmuyor; gerçek süreler F2b'de ölçülecek.
- `api.whatsapp.com/send` linki uzun olabilir (emoji ve Türkçe karakterler URL'de çok yer kaplar). Windows WhatsApp Desktop ve telefonda en uzun örnek taslakla emoji/satır sonu davranışı canlı olarak doğrulanacak (ADR-018).
- Gemini ücretsiz katman kotası: örnek üretimi ve buton denemeleri kotayı hızla tüketebilir.
