# GDG Haber Botu

GDG on Campus PAU için geliştirilen günlük teknoloji haberi taslak botudur. Her sabah `09:00`'da (`Europe/Istanbul`) güvenilir RSS kaynaklarından tek bir teknoloji haberi seçer; başlık, kısa özet, kaynak bağlantısı ve tartışma sorusundan oluşan Türkçe bir taslak hazırlar. Taslağı yetkili Telegram grubuna (isteğe bağlı olarak sabahları e-postaya da) gönderir. Core team beğendiği taslağı WhatsApp topluluğuna kendisi iletir. **Bot hiçbir platforma kendi başına paylaşım yapmaz.**

## İçindekiler

- [Hızlı Başlangıç (Sıfırdan Kurulum)](#hızlı-başlangıç-sıfırdan-kurulum)
- [Telegram Komutları](#telegram-komutları)
- [Taslak Mesajı ve Butonlar](#taslak-mesajı-ve-butonlar)
- [Zamanlama, Telafi ve Hız Sınırlama](#zamanlama-telafi-ve-hız-sınırlama)
- [Kaynak Yönetimi (Rebuild'siz)](#kaynak-yönetimi-rebuildsiz)
- [E-posta Kanalı (Brevo — İsteğe Bağlı)](#e-posta-kanalı-brevo--isteğe-bağlı)
- [Ortam Değişkenleri (`.env`)](#ortam-değişkenleri-env)
- [Yapılandırma (`config.json`)](#yapılandırma-configjson)
- [Docker ve Sunucuya Kurulum](#docker-ve-sunucuya-kurulum)
- [Mimari Özeti](#mimari-özeti)
- [Sık Sorunlar ve Çözümleri](#sık-sorunlar-ve-çözümleri)
- [Katkı ve Test](#katkı-ve-test)

---

## Hızlı Başlangıç (Sıfırdan Kurulum)

Aşağıdaki adımlar, projeyi sıfırdan kendi bilgisayarında çalıştırmak isteyen herkes için hazırlanmıştır.

### 1. Gereksinimler

- **Node.js 24+** (`node -v` ile kontrol edin) — *veya yalnızca container kullanacaksanız Docker*
- **Telegram hesabı** (test botu ve grubu açmak için)
- **Gemini API anahtarı** (yalnızca gerçek taslak üretirken; birim testleri için gerekmez)

### 2. Repoyu klonlayın ve testleri doğrulayın

```bash
git clone https://github.com/toprakkilic/gdghaberbotu.git
cd gdghaberbotu
npm ci
npm test
```

`npm test` yerleşik `node:test` çatısıyla çalışır, API anahtarı gerektirmez ve tüm testlerin (`fail 0`) geçtiğini gösterir.

### 3. `.env` dosyasını oluşturun ve Gemini anahtarını ekleyin

```bash
cp .env.example .env            # macOS / Linux
# Windows PowerShell: Copy-Item .env.example .env
```

[Google AI Studio](https://aistudio.google.com/apikey) üzerinden ücretsiz bir Gemini API anahtarı alın ve `.env` dosyasındaki `GEMINI_API_KEY=` satırına yazın.

### 4. Telegram test botu ve grubunu kurun

Sunucudaki gerçek bot ile aynı token'ı yerelde çalıştırmak `409 Conflict` hatasına yol açar. Yerel geliştirme için mutlaka ayrı bir **test botu** ve **test grubu** oluşturun:

1. Telegram'da `@BotFather` sohbetini açın ve `/newbot` komutuyla bir test botu oluşturun.
2. Verilen token'ı `.env` dosyasındaki `TELEGRAM_BOT_TOKEN=` alanına yazın. (`TELEGRAM_CHAT_ID` şimdilik **boş** kalsın.)
3. Telegram'da yeni bir test grubu oluşturun ve test botunu gruba ekleyin.
4. Grubu **supergroup** yapın (ör. grup ayarlarından *Sohbet geçmişi* ayarını *Görünür* yapın). Böylece grubun `-100...` ile başlayan kalıcı ID'si oluşur ve sonradan değişmez.
5. Botu başlatın:
   ```bash
   npm run dev
   ```
   `TELEGRAM_CHAT_ID` boş olduğu için bot güvenli `/id` modunda açılır (zamanlayıcı ve `/taslak` henüz çalışmaz).
6. Test grubunda `/id` komutunu gönderin. Bot hem **sohbet ID'sini** (`-100...`) hem de kendi **kullanıcı ID'nizi** yanıtlar.
7. `Ctrl+C` ile botu durdurun ve `-100...` değerini `.env` içindeki `TELEGRAM_CHAT_ID=` satırına yazın. *(İsterseniz ek yönetici olarak kullanıcı ID'nizi `TELEGRAM_ADMIN_IDS=` alanına da ekleyebilirsiniz.)*

> **Güvenlik adımı (özellikle prod bot için):** Bot yetkili gruba eklendikten sonra `@BotFather` → `/mybots` → botunuzu seçin → **Bot Settings** → **Allow Groups: kapalı** yapın. Böylece bot başka gruplara eklenemez.

### 5. Botu başlatın ve ilk doğrulamayı yapın

```bash
npm run dev      # Geliştirme modu (--watch ve --env-file-if-exists=.env)
# veya:
npm start        # Normal başlatma
```

Test grubunda sırayla şu komutları deneyin:

1. `/yardim` — tüm komutları ve kategori adlarını görmelisiniz.
2. `/kaynaklar` — aktif RSS kaynakları kategorilere göre listelenmeli.
3. `/taslak` — birkaç saniye (bazen 45 sn+) sonra önizleme, `<pre>` kopyalanacak metin ve 4 butonlu bir taslak gelmeli.
4. Telegram mesaj kutusuna `/` yazdığınızda botun otomatik kaydettiği komut menüsünü (`setMyCommands`) görebilirsiniz.

---

## Telegram Komutları

Bot yalnızca `.env` içindeki `TELEGRAM_CHAT_ID` grubundan gelen komutları ve buton tıklamalarını işler; başka sohbetlerden gelen istekler sessizce yok sayılır.

| Komut | Kim kullanabilir? | İşlevi |
|---|---|---|
| `/taslak` | Gruptaki herkes | Anında yeni bir taslak üretir. Önce *"⏳ Taslak hazırlanıyor…"* yer tutucusu atar; 45 sn'yi geçerse *"⏳ Hâlâ hazırlanıyor…"* yapar; bitince aynı mesaj taslağa dönüşür. E-posta göndermez. Hız sınırlamasına tabidir. |
| `/durum` | Gruptaki herkes | Son çalışma zamanını, tetikleyicisini, sonucunu, kaynağını, toplam token sayısını, varsa hata kodunu/kısa özetini, bugünkü manuel kullanım sayısını (`X / Y`) ve bir sonraki planlı çalışma saatini gösterir. |
| `/kaynaklar` | Gruptaki herkes | Aktif çalışma dosyasındaki (`storage/sources.json`) RSS kaynaklarını kategori adı ve koduyla (ör. `💻 Yazılım (dev)`) gruplayarak listeler. 4000 karakteri aşarsa otomatik böler. |
| `/kaynak_test` | Gruptaki herkes | Tüm aktif RSS kaynaklarını canlı test edip çalışan/hatalı özetini bildirir. LLM çağırmaz; eşzamanlı tek test çalışır. |
| `/kaynak_ekle <kategori> <url> <Kaynak Adı>` | Grup yöneticisi / `TELEGRAM_ADMIN_IDS` | Kategori, URL, ad, yinelenen kayıt ve canlı RSS doğrulamasından sonra kaynağı `storage/sources.json` dosyasına atomik olarak ekler (rebuild gerekmez). |
| `/kaynak_sil <Kaynak Adı veya URL>` | Grup yöneticisi / `TELEGRAM_ADMIN_IDS` | Verilen ad veya URL ile eşleşen kaynağı siler. Listede en az 1 kaynak kalmasını zorunlu kılar. |
| `/yardim` (`/help`) | Gruptaki herkes | Genel/yönetici komutlarını ve desteklenen kategorileri gösteren kısa Türkçe rehberi döndürür. |
| `/id` | Yetkili grup *(veya dev/boş `chatId`'de her yerden)* | Sohbet ID'sini ve (varsa) kullanıcı ID'sini döndürür. `NODE_ENV=production` ve `TELEGRAM_CHAT_ID` doluyken yalnızca yetkili grupta yanıt verir. |

### Komut kullanım örnekleri

```text
/taslak
/durum
/kaynaklar
/kaynak_test
/kaynak_ekle dev https://blog.cloudflare.com/rss/ Cloudflare Blog
/kaynak_ekle yazılım https://stackoverflow.blog/feed/ Stack Overflow Blog
/kaynak_sil Cloudflare Blog
/kaynak_sil https://blog.cloudflare.com/rss/
/yardim
/id
```

### Desteklenen kategoriler ve Türkçe takma adlar

`/kaynak_ekle` komutunda canonical kodlar veya Türkçe karşılıklar kullanılabilir; bot `sources.json` dosyasına her zaman canonical kodu yazar:

| Kategori | Canonical kod | Kabul edilen Türkçe takma adlar |
|---|---|---|
| 🤖 Yapay Zekâ | `ai` | `yz`, `yapayzeka`, `yapay-zeka`, `yapay_zeka` |
| 💻 Yazılım | `dev` | `yazılım`, `yazilim`, `gelistirme` |
| 🎮 Oyun | `gaming` | `oyun` |
| 🎓 Kariyer | `career` | `kariyer` |

> Bot açılışta Telegram komut menüsünü (`setMyCommands`) otomatik kaydeder. Telegram API hatası olursa yalnızca uyarı loglar ve botun açılışını engellemez.

---

## Taslak Mesajı ve Butonlar

Her taslak gruba **tek bir Telegram mesajı** olarak gelir: üstte okunur HTML önizleme, altta kopyalanabilir `<pre>` ham WhatsApp metni ve 4 inline buton.

```text
🤖 Başlık
Özet cümlesi.
🔗 Detaylı bilgi için: Kaynak Adı
💬 Tartışma sorusu?

📋 Kopyalanacak metin:
🤖 *Başlık*
Özet cümlesi.
🔗 Detaylı bilgi için: https://...
💬 Tartışma sorusu?
```

| Buton | İşlevi |
|---|---|
| `📲 WhatsApp'ta paylaş` | Taslağı `https://api.whatsapp.com/send?text=...` bağlantısıyla WhatsApp'ta hazır metin olarak açar. Otomatik gönderim yapmaz. |
| `✍️ Yeniden yaz` | Aynı haberi Gemini ile yeniden yazar ve mevcut mesajı yerinde günceller (`rw:<key>`). |
| `🔄 Başka haber` | Aynı zincirde daha önce önerilen haberleri dışlayarak farklı bir haber seçer ve mevcut mesajı günceller (`nx:<key>`). |
| `✅ Paylaşıldı` | Mesaja *"✅ Ad tarafından WhatsApp'a paylaşıldı · HH:MM"* notunu ekler, butonları kaldırır ve aynı günün diğer bekleyen/geç gelen taslaklarını kapatır (`ok:<key>`). |

**Önemli davranışlar:**
- **Sonuç kaybı yok:** Taslak üretimi sert zaman sınırını (`hardTimeoutMs`, varsayılan 3 dakika) aşarsa kilit açılır; arka plandaki çağrı sonradan tamamlanırsa sonuç çöpe atılmaz, gruba *"⏱️ Geç gelen taslak"* olarak ayrı mesajla gönderilir.
- **Günde 1 haber:** Bir taslak *Paylaşıldı* işaretlenince aynı yerel gündeki diğer bekleyen taslaklar `ℹ️ Bugünün haberi paylaşıldı.` notuyla kapatılır.
- **Eşzamanlı kilit (mutex):** Aynı anda tek üretim çalışır; çakışan ikinci `/taslak`/buton isteği *"Şu an başka bir taslak hazırlanıyor"* uyarısı alır.

---

## Zamanlama, Telafi ve Hız Sınırlama

- **Günlük zamanlama:** Varsayılan `0 9 * * *` (`Europe/Istanbul`, her gün 09:00).
- **Açılış telafisi:** Bot `morningStart` (`09:00`) ile `catchUpUntil` (`12:00`) arasında yeniden başlatılırsa ve o gün sabah/telafi çalışması yoksa otomatik olarak tek bir telafi taslağı (`startup`) üretir.
- **Tekrar (retry):** Zamanlanmış (`cron`) çalışma meşgul kilide veya geçici bir hataya (`429`, `5xx`, ağ hatası vb.) denk gelirse 2 dakika sonra **1 kez** tekrar dener. Kalıcı hatalarda (anahtar yok, aday kalmadı) tekrar yapmaz, doğrudan gruba bildirir.
- **Manuel hız sınırlama (kota koruması):** `/taslak`, *Yeniden yaz* ve *Başka haber* çağrıları varsayılan olarak **30 saniyede bir** (`manualCooldownMs`) ve **günde en fazla 15 kez** (`dailyManualLimit`) çalıştırılabilir. Reddedilen istekler kotadan düşmez. Sabah `cron` ve açılış telafisi bu sınırlardan muaftır.

### Sabah 09:00'ı beklemeden zamanlayıcıyı test etme

`.env` dosyanıza geçici olarak şu satırı ekleyip botu yeniden başlatın:

```env
SCHEDULE_OVERRIDE="*/2 * * * *"
```

Bot 2 dakikada bir gerçek cron gibi otomatik taslak üretir. **Test bitince bu satırı `#` ile kapatmayı unutmayın**, aksi halde Gemini ücretsiz kotasını tüketir.

---

## Kaynak Yönetimi (Rebuild'siz)

RSS kaynakları **Docker imajını yeniden derlemeden Telegram üzerinden** yönetilebilir:

- `data/sources.json` yalnızca sıfır kurulumdaki **başlangıç (seed)** dosyasıdır.
- Bot açılışında `SOURCES_PATH` (varsayılan `./storage/sources.json`, Docker'da `/app/storage/sources.json`) yoksa `data/sources.json` oraya kopyalanır. Mevcut dosya hiçbir zaman ezilmez.
- `/kaynak_ekle` ile eklenen kaynaklar önce canlı RSS doğrulamasından geçer; geçerli değilse kaydedilmez.
- Yazma işlemleri atomik olarak (geçici dosya + `rename`) yapılır; aynı anda birden fazla komut gelse bile kuyrukta sıralanır.
- İçerik hattına ait yardımcı script'ler (`npm run check-sources`, `npm run generate-draft -- --dry-run`) için [KULLANIM_KILAVUZU.md](./KULLANIM_KILAVUZU.md) dosyasına bakın.

---

## E-posta Kanalı (Brevo — İsteğe Bağlı)

E-posta kanalı **varsayılan olarak kapalıdır**. Açıldığında **yalnızca sabah ve açılış telafisi taslakları** (`cron` / `startup`) e-postaya gider; `/taslak` ve buton yenilemeleri e-postaya gönderilmez.

Açmak için:
1. Brevo'da gönderen e-posta adresinizi doğrulayın ve bir API anahtarı oluşturun.
2. `.env` dosyasına `BREVO_API_KEY=...` ekleyin.
3. `config.json` dosyasında şu bölümü düzenleyin:
   ```json
   "email": {
     "enabled": true,
     "from": "dogrulanmis-adres@ornek.com",
     "to": ["alici1@ornek.com", "alici2@ornek.com"]
   }
   ```
   Eksik ayar (`BREVO_API_KEY`, `from` veya `to`) varsa bot çökmez; uyarı loglayarak e-posta kanalını otomatik kapatır.

---

## Ortam Değişkenleri (`.env`)

Gizli bilgiler yalnızca `.env` dosyasında tutulur; `.env` dosyası `.gitignore` içindedir, asla commit etmeyin.

| Değişken | Zorunlu mu? | Varsayılan | Açıklama |
|---|---|---|---|
| `TELEGRAM_BOT_TOKEN` | **Evet** | — | BotFather'dan alınan bot token'ı. Eksikse bot temiz bir hata loglayıp çıkar. |
| `TELEGRAM_CHAT_ID` | Normal çalışma için evet | — | Yetkili Telegram grubunun ID'si (`-100...`). Boşsa bot yalnızca `/id` modunda açılır. |
| `GEMINI_API_KEY` | Taslak üretimi için evet | — | Google AI Studio Gemini API anahtarı. |
| `GEMINI_MODEL` | Hayır | `gemini-2.5-flash` | Kullanılacak Gemini model adı. |
| `LLM_PROVIDER` | Hayır | `gemini` | İçerik hattının kullanacağı LLM sağlayıcısı. |
| `DB_PATH` | Hayır | `./storage/haber-botu.sqlite` | SQLite veritabanı yolu. Docker'da `/app/storage/haber-botu.sqlite` olarak ayarlanır. |
| `SOURCES_PATH` | Hayır | `<DB_PATH klasörü>/sources.json` | Çalışma RSS kaynak dosyası yolu (Docker'da `/app/storage/sources.json`). |
| `TELEGRAM_ADMIN_IDS` | Hayır | — | `/kaynak_ekle` ve `/kaynak_sil` için ek yetkili Telegram kullanıcı ID'leri (virgülle ayrılmış). Grup yöneticileri ve özel sohbet sahibi bu liste olmadan da yetkilidir. |
| `BREVO_API_KEY` | E-posta açıksa evet | — | Brevo HTTP API anahtarı. |
| `NODE_ENV` | Hayır | `development` | `development` veya `production`. Docker'da `production` yapılır. |
| `SCHEDULE_OVERRIDE` | Hayır | — | Geliştirmede `config.json` `schedule` değerini ezer (ör. `*/2 * * * *`). Telafi penceresini etkilemez. |

---

## Yapılandırma (`config.json`)

Gizli olmayan, ortamdan bağımsız ayarlar `config.json` dosyasında tutulur (`TELEGRAM_CHAT_ID` bilinçli olarak burada yer almaz). Bot açılışta değerleri doğrular; geçersiz bir cron ifadesi, saat dilimi veya süre varsa anlaşılır bir hatayla çıkar.

| Alan | Varsayılan | Açıklama |
|---|---|---|
| `schedule` | `"0 9 * * *"` | Günlük taslak üretimi cron ifadesi (varsayılan her gün 09:00). |
| `morningStart` | `"09:00"` | Açılış telafi penceresinin başlangıç saati (`HH:MM`). |
| `catchUpUntil` | `"12:00"` | Açılış telafisi bitiş saati (`HH:MM`). `morningStart < catchUpUntil` olmalıdır. |
| `timezone` | `"Europe/Istanbul"` | Cron, telafi penceresi ve mesaj/durum saatleri için IANA saat dilimi. |
| `slowNoticeMs` | `45000` | Yavaş üretim ara durum bildirimi süresi (ms, `> 0`). |
| `hardTimeoutMs` | `180000` | Taslak üretimi sert zaman sınırı (ms, `> 0`). |
| `retryDelayMs` | `120000` | Cron geçici hatada / meşgulde tek tekrar bekleme süresi (ms, `> 0`). |
| `manualCooldownMs` | `30000` | Manuel üretimler arası minimum bekleme süresi (ms; `0` = kapalı). |
| `dailyManualLimit` | `15` | Bir yerel günde maksimum manuel taslak üretimi (`0` = sınırsız). |
| `channels.telegram.enabled` | `true` | Telegram kanalının açık/kapalı durumu. |
| `channels.email.enabled` | `false` | E-posta kanalı (varsayılan kapalı; yalnızca sabah/telafi taslağı gönderir). |
| `channels.email.from` | `""` | Brevo'da doğrulanmış gönderen e-posta adresi. |
| `channels.email.to` | `[]` | Sabah taslağını alacak alıcı e-posta adresleri listesi. |

---

## Docker ve Sunucuya Kurulum

Container `node:24-bookworm-slim` imajında `node` (`UID/GID 1000`) kullanıcısıyla çalışır. Long polling kullanıldığı için port açılmaz (`ports` yok).

1. Sunucuda `.env` dosyasını oluşturup gerçek değerleri doldurun (`cp .env.example .env`).
2. Kalıcı veri klasörünü oluşturun ve Linux sunucuda sahipliği `node` kullanıcısına (`1000:1000`) verin:
   ```bash
   mkdir -p ./storage
   sudo chown -R 1000:1000 ./storage
   ```
3. Container'ı derleyip arka planda başlatın:
   ```bash
   docker compose up -d --build
   ```
4. Sık kullanılan yönetim komutları:
   ```bash
   docker compose logs -f     # Canlı logları izle
   docker compose restart     # Yeniden başlat (SQLite ve kaynaklar korunur)
   docker compose down        # Durdur ve container'ı kaldır
   ```

Önemli notlar:
- `compose.yaml`, `DB_PATH=/app/storage/haber-botu.sqlite`, `TZ=Europe/Istanbul` ve `NODE_ENV=production` değerlerini zorlar (yerel `.env` içindeki aynı isimli değerleri ezer).
- `stop_grace_period: 15s` ayarlıdır; kapanışta süren taslak üretiminin en fazla 10 saniye düzgünce tamamlanması beklenir.
- Log rotasyonu `json-file` sürücüsüyle `max-size: "10m"`, `max-file: "3"` olarak yapılandırılmıştır.
- `./storage` klasörünün yedeğini alarak hem veritabanını (`haber-botu.sqlite`) hem güncel RSS listesini (`sources.json`) yedeklemiş olursunuz.

---

## Mimari Özeti

| Katman | Sorumluluk | Konum |
|---|---|---|
| İçerik hattı (Kişi A) | RSS toplama, eleme, seçim, Gemini ile Türkçe taslak yazma ve doğrulama | `src/content/`, `data/sources.json`, `scripts/` |
| Dağıtım ve altyapı (Kişi B) | Telegram botu (`grammy`), inline butonlar, yetki/admin kontrolü, hız sınırlama, kaynak yönetim servisi, zamanlama (`node-cron`), e-posta (Brevo HTTP API), SQLite durum tabloları (`drafts`, `runs`), Docker | `src/bot/`, `src/channels/`, `src/services/`, `src/config/`, `src/scheduler.js`, `src/index.js` |

İçerik hattının ayrıntıları, doğrulama kuralları ve yardımcı script'leri için [KULLANIM_KILAVUZU.md](./KULLANIM_KILAVUZU.md) dosyasına bakın.

---

## Sık Sorunlar ve Çözümleri

- **`409 Conflict` hatası:** Aynı `TELEGRAM_BOT_TOKEN` ile iki süreç aynı anda çalışıyordur (ör. yerelde `npm run dev` açıkken sunucuda Docker container'ı çalışıyordur). Yerel testlerde ayrı bir test botu kullanın veya diğer süreci durdurun.
- **Gemini ücretsiz kota (`429` / `RESOURCE_EXHAUSTED`):** Peş peşe `/taslak` ve buton denemeleri kotayı hızla tüketebilir. `cron` geçici hatada 2 dk sonra 1 kez tekrar dener; manuel işlemlerde biraz bekleyip tekrar deneyin.
- **Bot grupta yanıt vermiyor (`chatId`):** `.env` içindeki `TELEGRAM_CHAT_ID` değerini kontrol edin. Grup sonradan **supergroup** olduysa ID değişmiş olabilir; `/id` ile güncel `-100...` ID'sini alın. `TELEGRAM_CHAT_ID` boş bırakılırsa bot yalnızca `/id` modunda açılır.
- **`Bu komut yalnızca grup yöneticilerine açıktır`:** `/kaynak_ekle` ve `/kaynak_sil` yalnızca grup yöneticileri (`getChatAdministrators` / `getChatMember` fallback), anonim grup yöneticisi, özel sohbet (`private`) sahibi veya `TELEGRAM_ADMIN_IDS` listesindekilere açıktır. Bot grupta yönetici değilken API hatası verirse konsolda `admin_check_failed` logu görünür; `/id` çıktısındaki kullanıcı ID'nizi `TELEGRAM_ADMIN_IDS` alanına ekleyebilir veya botu grupta yönetici yapabilirsiniz.
- **Windows WhatsApp Desktop'ta emojilerin `` görünmesi:** Bot, eski `wa.me` yönlendirmesi yerine `api.whatsapp.com/send?text=...` bağlantısını kullanır. Bazı eski Windows WhatsApp Desktop sürümleri protokol aktarımında yine 4 baytlık emojileri bozabilir; bu durumda Telegram mesajındaki `<pre>` kutusunu tek tıkla kopyalayıp yapıştırmak emojileri bozulmadan taşır.
- **`RATE_LIMITED` uyarısı:** `/taslak` ve buton yenilemeleri varsayılan olarak 30 sn'de bir ve günde 15 kez kullanılabilir (`config.json`). Bugünkü kullanım `/durum` içinde görünür.
- **`storage` yazma izni hatası (Linux):** `mkdir -p ./storage && sudo chown -R 1000:1000 ./storage` çalıştırıp container'ı yeniden başlatın.
- **`DB_PATH` çakışması:** Docker volume'u `/app/data` yerine `/app/storage` klasörüne bağlanmalıdır. İçerik hattı script'lerini yerelde çalıştırırken aynı veritabanını kullanmak için `.env` içinde `DB_PATH=./storage/haber-botu.sqlite` tanımlı olmalıdır.

---

## Katkı ve Test

- Çalışma dalı: `feature/haber-botu-dagitim` (`main` dalına doğrudan commit atılmaz; değişiklikler PR ile birleştirilir).
- Birim testleri (API anahtarı gerekmez, yerleşik `node:test`):
  ```bash
  npm test
  ```
- `src/content/` klasörü Kişi A'nın sorumluluğundadır; dağıtım katmanı geliştirmelerinde bu klasöre dokunulmaz.
