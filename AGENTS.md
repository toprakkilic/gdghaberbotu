# AGENTS.md — GDG Haber Botu

Bu dosya, repoda çalışan kodlama ajanları (Claude Code, Antigravity vb.) için giriş noktasıdır. Her oturumun başında okunur.

## Proje bir cümlede

Bot her sabah 09:00'da (Europe/Istanbul) güvenilir RSS kaynaklarından tek bir teknoloji haberi seçer. Bu haberden kısa bir Türkçe taslak hazırlar: başlık, özet, kaynak linki ve tartışma sorusu. Taslağı Telegram grubuna (isteğe bağlı olarak e-postaya da) gönderir. Core team beğendiği taslağı WhatsApp topluluğuna kendisi iletir. **Bot hiçbir platforma kendi başına paylaşım yapmaz.**

## Repo ve kurulum

- **Kişi A'nın reposu:** https://github.com/toprakkilic/gdghaberbotu (içerik hattı, `main`). Hedef repo (gdgocpau organizasyonunda ayrı repo mu, bu repo mu) henüz kesinleşmedi; kesinleşince burayı güncelle.
- A'nın kodu `main`'de, 18 Aralık 2026 itibarıyla son commit `1540f4c` ("init"). A bu tarihten sonra push etmiş olabilir: **işe başlamadan `git pull` yap ve `git log --oneline -10` ile bak.** `src/content/` değiştiyse `docs/spec.md` §2'deki sözleşmeyi koda karşı yeniden doğrula.
- Kurulum:
  ```bash
  git clone https://github.com/toprakkilic/gdghaberbotu.git && cd gdghaberbotu
  git checkout -b feature/haber-botu-dagitim
  npm ci && npm test      # 17 test geçmeli, API anahtarı gerekmez
  cp .env.example .env    # sonra TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, GEMINI_API_KEY doldurulur
  ```
- Bu dosya ve `docs/` klasörü repo köküne kopyalanır. Ekibin özgün proje belgesi `docs/proje-belgesi.md` olarak eklenmişse (varsa) kabul kriterleri ve "dikkat edilecekler" için oradan da okunabilir; çelişki olursa `docs/spec.md` ve `docs/decisions.md` önceliklidir.
- A'nın kullanım kılavuzu repoda: `KULLANIM_KILAVUZU.md` (özellikle §2.E entegrasyon, §3 özelleştirme, §5 sorunlar).

## İş bölümü

| Alan | Sahibi | Klasör | Durum |
|---|---|---|---|
| İçerik hattı (topla → ele → seç → yaz → doğrula) | Kişi A | `src/content/`, `data/sources.json`, `scripts/`, `tests/*` (mevcut) | Tamamlandı, `main`'de |
| Dağıtım ve altyapı (Telegram, e-posta, cron, Docker) | Kişi B (bu çalışma alanının sahibi) | `src/bot/`, `src/channels/`, `src/services/`, `src/config/`, `src/index.js`, `Dockerfile`, `compose.yaml` | Başlıyor |

**Kural:** `src/content/**` Kişi A'nın alanıdır. Bu klasörde değişiklik **yapma**. Bir değişiklik gerekiyorsa gerekçesiyle birlikte `docs/state.md` içindeki "Kişi A'ya sorular" bölümüne yaz ve dur. Tek istisna: içerik hattını **çağıran** kod yazmak (import etmek serbest).

## Oturum başı rutini

1. `docs/state.md` dosyasını oku: neredeyiz, sıradaki iş ne?
2. `docs/plan.md` içinde sıradaki fazı oku. Faz kapsamının dışına çıkma.
3. Mimari soru çıkarsa önce `docs/architecture.md` ve `docs/decisions.md` dosyalarına bak. Orada verilmiş bir kararı değiştirmeden önce kullanıcıya sor.
4. Gereksinim ve kabul kriterleri için `docs/spec.md` dosyasına bak.

## Oturum sonu rutini (her görev bitince)

1. `npm test` çalıştır, hepsi geçmeli.
2. `docs/state.md` dosyasını güncelle: biten maddeleri işaretle, sıradaki adımı yaz.
3. `docs/log.md` dosyasının **sonuna** tarihli bir giriş ekle: ne yapıldı, neden, nelere dikkat edildi.
4. Yeni bir mimari karar verildiyse `docs/decisions.md` dosyasına ADR olarak ekle (bağlam, karar, gerekçe, sonuç).
5. Küçük ve anlamlı commit'ler at (örnek: `feat(bot): yetki middleware'i`). `main`'e doğrudan commit atma; çalışma dalı `feature/haber-botu-dagitim`.

## Teknik çerçeve

- **Çalışma ortamı:** Node.js 24, ESM (`"type": "module"`). TypeScript yok; tipler JSDoc ile yazılır (A'nın kodu da böyle).
- **Test:** Yerleşik `node:test` (`npm test` → `node --test tests/*.test.js`). Ek test çatısı ekleme.
- **Paketler (B tarafı):** `grammy` (Telegram), `node-cron` (zamanlama), e-posta için `fetch` ile Brevo HTTP API ya da `nodemailer`. Yeni bağımlılık eklemeden önce gerçekten gerekli mi diye düşün. Paket API'lerinde emin değilsen tahmin etme; resmi dokümana bak.
- **Ortam değişkenleri:** `node --env-file-if-exists=.env` ile okunur (dotenv paketi yok). Gizli bilgiler yalnızca `.env` dosyasında durur, gizli olmayan ayarlar `config.json` dosyasında.
- **Dil:** Kullanıcıya görünen bütün metinler (Telegram mesajları, hata bildirimleri, README) düzgün Türkçe yazılır. Kod yorumları mevcut dosyaların üslubuna uyar.

## Komutlar

```bash
npm ci                       # bağımlılıklar
npm test                     # bütün birim testleri (API anahtarı gerekmez)
npm run check-sources        # RSS kaynaklarını canlı dene (A'nın scripti)
npm run generate-draft -- --dry-run   # tek taslak üret, veritabanına yazma (A'nın scripti)
npm start                    # botu başlat (Faz 0'da eklenecek)
npm run dev                  # botu --watch ile başlat (Faz 0'da eklenecek)
```

## Kesin kurallar

- **Gizli bilgi:** Bot token'ını, API anahtarlarını ve chat ID'lerini koda, teste, loga veya commit'e yazma. `.env` dosyası `.gitignore`'da.
- **Yetki:** Bot yalnızca `TELEGRAM_CHAT_ID` grubundan gelen komutları ve buton tıklamalarını işler. Bu kontrol tek bir middleware'de yapılır, handler'lara dağıtılmaz.
- **Çökmeme:** RSS, LLM, Telegram veya e-posta hatası süreci düşürmez. Hata yakalanır, loglanır ve gruba bildirilir.
- **Sonuç kaybı yok:** Üretilen bir taslak hiçbir koşulda sessizce çöpe atılmaz (ADR-011); A'nın kodu haberi üretim anında "görüldü" sayar.
- **Hata mesajları:** Gruba ham hata metni gitmez; `classifyError` çıktısındaki kullanıcı mesajı gider (ADR-016).
- **Telif:** Makale metni hiçbir kanala gönderilmez. Yalnızca taslak (`draft.text` ya da alanları) ve link gönderilir.
- **WhatsApp:** Otomatik gönderim yok. Yalnızca `wa.me` paylaşım linki var.

## Doküman haritası

| Dosya | İçerik |
|---|---|
| `docs/spec.md` | Kişi B'nin kapsamı, A ile sözleşme (gerçek koda göre), kabul kriterleri |
| `docs/architecture.md` | Modüller, veri akışı, SQLite tabloları, mesaj yapısı, hata yönetimi, Docker |
| `docs/decisions.md` | Mimari kararlar ve gerekçeleri (ADR) |
| `docs/plan.md` | Fazlara bölünmüş iş planı, her fazın bitti kriteri ve test adımları |
| `docs/state.md` | Güncel durum, sıradaki adım, açık sorular |
| `docs/log.md` | Tarihli çalışma günlüğü (sadece sona ekle) |
| `KULLANIM_KILAVUZU.md` | Kişi A'nın içerik hattı kılavuzu |
