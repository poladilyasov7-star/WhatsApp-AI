# WhatsApp AI

Groq API ilə daxil olan WhatsApp şəxsi mesajlarına avtomatik cavab verən Node.js layihəsi. Dashboard mobil uyğun hazırlanıb.

> **Vacib xəbərdarlıq:** Bu layihə QR bağlantısı üçün Baileys adlı qeyri-rəsmi WhatsApp Web kitabxanasından istifadə edir. Bu, WhatsApp/Meta tərəfindən rəsmi API deyil. Hesabın məhdudlaşdırılması və sessiyanın istənilən vaxt qırılması riski var. İstifadə etməzdən əvvəl WhatsApp şərtlərini yoxla. Rəsmi və daha etibarlı inteqrasiya üçün WhatsApp Business Cloud API istifadə et (onda QR skan edilmir).

## Lokal işə salmaq

1. Node.js 20 və ya daha yenisini quraşdır.
2. Bu qovluqda terminal aç:
   ```bash
   npm install
   ```
3. `.env.example` faylını `.env` adı ilə kopyala və dəyərləri doldur:
   - `GROQ_API_KEY`: Groq Console-dan yaratdığın API açarı.
   - `ADMIN_PASSWORD`: dashboard üçün güclü şifrə.
   - `SESSION_SECRET`: uzun, təsadüfi mətn.
   - `AUTH_DIR`: WhatsApp sessiya qovluğunun yolu.
4. Serveri başlat:
   ```bash
   npm start
   ```
5. Brauzerdə `http://localhost:3000` aç, admin şifrəsini daxil et.
6. Dashboard-da QR görünəndə WhatsApp → Parametrlər → Qoşulmuş cihazlar → Cihaz qoş bölməsindən skan et.

## GitHub-a yükləmək

1. GitHub-da yeni, boş repository yarat.
2. `.env` faylını heç vaxt GitHub-a yükləmə. `.gitignore` onu qoruyur.
3. Layihə qovluğunda:
   ```bash
   git init
   git add .
   git commit -m "Initial WhatsApp AI project"
   git branch -M main
   git remote add origin https://github.com/USERNAME/REPOSITORY.git
   git push -u origin main
   ```
   `USERNAME` və `REPOSITORY` hissələrini öz GitHub məlumatlarınla dəyiş.

## Render-də yayımlamaq

**Vacib:** WhatsApp sessiyasının server restartından sonra itməməsi üçün Render-də persistent disk lazımdır. `render.yaml` disk konfiqurasiyası ilə nümunə verir. Disk istifadə etmək üçün uyğun ödənişli Render planı tələb oluna bilər; pulsuz instansiya 24/7 zəmanəti vermir.

1. Render hesabında **New → Blueprint** seç və GitHub repository-ni bağla. Alternativ olaraq **New → Web Service** seç.
2. Web Service parametrləri:
   - Runtime: Node
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Health Check Path: `/api/health`
3. Persistent Disk yarat:
   - Mount Path: `/var/data`
   - `AUTH_DIR=/var/data/whatsapp-auth`
4. Environment Variables əlavə et:
   - `GROQ_API_KEY` = Groq API açarın
   - `ADMIN_PASSWORD` = güclü dashboard şifrən
   - `SESSION_SECRET` = uzun təsadüfi mətn
   - `GROQ_MODEL` = `llama-3.3-70b-versatile`
   - `AI_ENABLED` = `true`
   - `AUTH_DIR` = `/var/data/whatsapp-auth`
5. Deploy tamamlandıqdan sonra Render URL-ni aç, admin şifrəsi ilə daxil ol və QR kodu skan et.

## Dashboard funksiyaları

- WhatsApp bağlantı statusu və QR kodu
- Groq API mövcudluğu və model adı
- AI cavablarını aktiv/deaktiv etmək
- AI system prompt-u dəyişmək
- Cari server sessiyasının mesaj tarixçəsi
- WhatsApp sessiyasından çıxış

## Təhlükəsizlik və məhdudiyyətlər

- `.env`, API açarları və WhatsApp auth fayllarını GitHub-a yükləmə.
- Dashboard parolunu güclü seç və HTTPS Render URL-dən istifadə et.
- Mesaj tarixçəsi hazırda yaddaşda saxlanır; server yenidən başladıqda tarixçə silinir.
- AI yalnız mətn mesajlarına cavab verir; qrup söhbətləri, statuslar və media faylları cavablandırılmır.
- Bu versiya gələn şəxsi mesajlara cavab verir. Spam göndərmək və ya icazəsiz kütləvi mesajlaşma üçün nəzərdə tutulmayıb.
- WhatsApp Web protokolu dəyişərsə, kitabxana yeniləməsi lazım ola bilər.


## Render deployment note (fixed package layout)

The ZIP archive has `server.js`, `package.json`, and the `public/` folder at its root.
When uploading to GitHub, upload the *contents* of this project folder into the
repository root (do not create an extra nested `whatsapp-ai-full/` directory).
In Render, leave Root Directory empty. Use `npm install` as Build Command and
`npm start` as Start Command.

The server now checks whether `AUTH_DIR` is writable. If the Render disk path
is unavailable, it falls back to `/tmp/whatsapp-auth` so the web service can
start. `/tmp` is temporary: WhatsApp pairing may need to be repeated after a
restart unless a writable persistent disk is attached.


## V3 düzəlişi
Baileys ESM export uyğunluğu düzəldildi: server artıq socket factory-ni default və ya named export-dan tapır. Bu, `makeWASocket is not a function` xətasını aradan qaldırmaq üçündür. `WEB_DIR`-ə uyğun catch-all route da düzəldildi.


## AI təlimatının yadda saxlanması (V4)

Dashboard-da “Təlimatı yadda saxla” seçildikdə təlimat serverdə `settings.json` faylına yazılır və səhifə yenilənəndə yenidən yüklənir. Render Persistent Disk `/var/data` yoluna qoşulubsa, server restart və deploy-dan sonra da qalır. Disk yoxdursa, test üçün `/tmp` istifadə edilir; bu halda server restartında ayarlar itə bilər.

Render Environment: `DATA_DIR=/var/data`, `AUTH_DIR=/var/data/whatsapp-auth`, `GROQ_MODEL=openai/gpt-oss-120b`.


## V6 — Səsli mesajlar

- Gələn WhatsApp audio/PTT mesajları Groq Whisper `whisper-large-v3-turbo` ilə mətnə çevrilir.
- AI cavabı normal mətn kimi göndərilir.
- Paneldə **AI səsli cavab göndərsin** aktiv edilərsə, Groq TTS cavabın audio versiyasını da göndərməyə çalışır.
- Kişi/qadın səs seçimi və səsli cavabın aktiv/deaktiv ayarı paneldə yadda saxlanılır.
- TTS səsli cavabı yalnız Groq-un hazırkı Orpheus modellərinin dəstəklədiyi ingilis və Səudiyyə ərəb dili üçün işləyir. Azərbaycan və türk dillərində mətn cavabı göndərilir, audio yaradılmır.
- Səsli cavab üçün Groq TTS qiymətləndirməsi və hesab limitləri tətbiq oluna bilər; pulsuz olduğuna zəmanət yoxdur.

### Render Environment
Mövcud `GROQ_API_KEY` kifayətdir. İstəyə görə:
- `VOICE_ENABLED=false` (paneldən aktiv edilə bilər)
- `VOICE_GENDER=male` və ya `female`

Build Command: `npm install`
Start Command: `npm start`

## V7 — Dil tanıma, yazı səhvləri və söhbət yaddaşı

- AI son mesajın dilini avtomatik müəyyən edir və yazı səhvləri, danışıq dili, qısaltmalar olsa belə həmin dildə cavab verməyə çalışır.
- Mesajın mənası bir neçə cür başa düşülə bilərsə, səhv təxmin etmək əvəzinə həmin dildə qısa dəqiqləşdirmə soruşur.
- Hər WhatsApp nömrəsi üçün ayrıca söhbət konteksti saxlanılır. Son 8 sual-cavab (16 mesaj) növbəti cavablara kontekst kimi verilir.
- Söhbət yaddaşı `DATA_DIR/conversations.json` faylında saxlanır. Render-də `/var/data` Persistent Disk qoşulubsa, deploy/restart zamanı qorunur.
- Persistent Disk yoxdursa, tətbiq `/tmp` qovluğuna keçir; bu müvəqqəti yaddaşdır və server yenidən başladıqda silinə bilər. Həqiqi davamlı yaddaş üçün Render-də Persistent Disk və `DATA_DIR=/var/data` tələb olunur.
- Söhbət mətnləri şəxsi məlumat ola bilər; server diskində saxlanılır. Bu faylı GitHub-a yükləməyin.


## V9 media və səs funksiyaları

- Səsli cavab `node-edge-tts` vasitəsilə Microsoft Edge-in onlayn TTS xidmətindən yaradılır; ayrıca API açarı tələb etmir. Azərbaycan dili üçün `az-AZ-BabekNeural` (kişi) və `az-AZ-BanuNeural` (qadın) səsləri seçilir. Xidmət üçüncü tərəf API açarı olmadan işləsə də, Microsoft xidmətində dəyişiklik və ya limitlər ola bilər.
- Şəkil analizi Groq Vision `qwen/qwen3.8-27b` modeli ilə aparılır.
- Video analizi videodan maksimum 3 kadr götürür; video səsi bu versiyada analiz edilmir.
- WhatsApp qrup zənginə qoşulma bu layihədə dəstəklənmir.


## V10.3 — Pulsuz loqo yaratma və şəkil redaktəsi

- Şəkil yaratma və mövcud şəkli redaktə etmə AI Horde-un könüllü hesablama şəbəkəsi ilə işləyir.
- Əlavə şəkil API açarı və Render Environment dəyişəni tələb olunmur.
- WhatsApp-da `Mənə mavi rəngdə, ... adlı loqo hazırla` yazıldıqda şəkil yaradılır və söhbətə göndərilir.
- Mövcud şəkli redaktə etmək üçün şəkli caption ilə göndər: `Bu loqonun rəngini dəyiş, fonu ağ et`.
- Anonim sorğular ən aşağı növbə prioritetindədir; nəticə bir neçə dəqiqə çəkə, xidmət məşğul olanda gecikə və ya sorğu uğursuz ola bilər. Pulsuz və açarsız istifadə rahatlığı üçün bu kompromis var.
- Nəticənin keyfiyyəti seçilən könüllü worker/modeldən asılıdır. Xüsusilə loqolarda yazıların hərf-hərf düzgün çıxmasına zəmanət yoxdur.
- Şəkil sorğuları təhlükəsiz məzmun filtri ilə göndərilir. Groq açarı şəkil yaratmır; Groq yalnız söhbət və mövcud media analizində istifadə edilir.

İstifadə: yeni loqo üçün mətn mesajı göndər; redaktə üçün şəkli və dəyişiklik göstərişini eyni WhatsApp mesajında caption kimi göndər. Render-də `POLLINATIONS_API_KEY`, `IMAGE_GEN_MODEL` və `IMAGE_EDIT_MODEL` artıq lazım deyil.


## V10.3 — Anonim şəkil limiti düzəlişi
- AI Horde sorğuları 512×512 və 20 addımla göndərilir ki, anonim istifadə üçün iş yükü azalsın.
- Xidmət Kudos/upfront iş limiti xətası verərsə, sistem avtomatik 448×448 və 15 addımla bir dəfə yenidən cəhd edir.
- Əlavə şəkil API açarı tələb olunmur; anonim növbə və xidmətin cari limitləri yenə də tətbiq olunur.


## V10.4 — Telefon nömrəsi ilə qoşulma, avtomatik bərpa və stiker analizi

- Dashboard-da QR əvəzinə əsas üsul kimi telefon nömrəsi ilə WhatsApp Pairing Code almaq mümkündür. Nömrəni ölkə kodu ilə yaz (məsələn, Azərbaycan üçün `994...`). WhatsApp → Qoşulmuş cihazlar → Cihaz qoş → Telefon nömrəsi ilə qoş bölməsinə daxil olub kodu yaz. QR kod alternativ olaraq saxlanılıb.
- Bağlantı kəsiləndə sessiya faylları silinmir. Server artan fasilələrlə avtomatik yenidən qoşulmağa çalışır; əvvəlki sessiya `AUTH_DIR` daimi diskdədirsə yenidən pairing tələb olunmamalıdır.
- Gələn WhatsApp stikerləri WebP-dən şəkilə çevrilir, Groq Vision ilə məzmunu/emosiyası analiz edilir və AI həmin kontekstə uyğun mətn cavabı yaradır.
- İstifadəçinin verdiyi əsas davranış təlimatı standart sistem prompt-u kimi əlavə edilib; dashboard-dan dəyişib yadda saxlamaq mümkündür.

### Davamlı bağlantı üçün Render

`render.yaml` Starter plan və `/var/data` persistent disk nümunəsini saxlayır. Render-də disk mount path `/var/data`, `AUTH_DIR=/var/data/whatsapp-auth`, `DATA_DIR=/var/data` olmalıdır. Disk qoşulmayıbsa və ya yazıla bilmirsə server `/tmp`-ə keçir və sessiya restartdan sonra itə bilər.

**24/7 və internet barədə:** WhatsApp mesajlarını qəbul/göndərmək üçün həm telefon hesabının, həm də serverin internetə çıxışı olmalıdır. İnternet tam kəsiləndə mesaj ötürülməsi mümkün deyil; internet qayıdanda server avtomatik yenidən qoşulmağa çalışır. Render planı, texniki fasilələr və WhatsApp-ın öz məhdudiyyətləri səbəbindən 100% fasiləsiz işləmə zəmanəti yoxdur. Bu layihə Baileys qeyri-rəsmi WhatsApp Web bağlantısından istifadə edir; rəsmi WhatsApp Business Cloud API daha uyğun istehsal inteqrasiyasıdır, amma pairing-code/QR üsulu deyil.
